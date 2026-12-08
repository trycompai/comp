// Organization.logo is an S3 key in the shared org-assets bucket. Only a key
// under the organization's own prefix may be presigned.
export function isOwnLogoKey({
  organizationId,
  key,
}: {
  organizationId: string;
  key: string | null | undefined;
}): boolean {
  if (!key || !organizationId) return false;
  return key.startsWith(`${organizationId}/`);
}
