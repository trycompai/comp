import { APIError } from 'better-auth/api';
import { isOwnLogoKey } from '../organization/logo-key';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Organization.logo is an S3 key that signers and the purge trust only under
 * the organization's own prefix. better-auth's create and update routes store
 * it unchecked, so: create drops any caller logo (uploads come later through
 * /v1/organization/logo), and update keeps only an own-prefix key or a clear.
 * Without body.organizationId, better-auth updates the session's active org.
 */
export async function enforceOrganizationLogoPolicy({
  path,
  body,
  getActiveOrganizationId,
}: {
  path: string;
  body: unknown;
  getActiveOrganizationId: () => Promise<string | null | undefined>;
}): Promise<void> {
  const record = asRecord(body);
  if (!record) return;

  if (path === '/organization/create') {
    if ('logo' in record) delete record.logo;
    return;
  }

  if (path !== '/organization/update') return;
  const data = asRecord(record.data);
  if (!data || !('logo' in data)) return;

  const logo = data.logo;
  if (logo === null || logo === undefined || logo === '') return;

  const organizationId =
    typeof record.organizationId === 'string'
      ? record.organizationId
      : ((await getActiveOrganizationId()) ?? '');
  if (typeof logo === 'string' && isOwnLogoKey({ organizationId, key: logo }))
    return;

  throw new APIError('BAD_REQUEST', {
    message: 'Logo must be a key scoped to this organization',
  });
}
