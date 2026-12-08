export function isUnderOrganizationPrefix({
  organizationId,
  key,
}: {
  organizationId: string;
  key: string;
}): boolean {
  return organizationId.length > 0 && key.startsWith(`${organizationId}/`);
}

// Logo keys are written by uploadLogo as `${organizationId}/logo/...`. The
// column is also writable through better-auth, so readers and the purge must
// not trust a key outside the organization's own prefix.
export function isOwnLogoKey({
  organizationId,
  key,
}: {
  organizationId: string;
  key: string | null | undefined;
}): boolean {
  if (!key) return false;
  return isUnderOrganizationPrefix({ organizationId, key });
}
