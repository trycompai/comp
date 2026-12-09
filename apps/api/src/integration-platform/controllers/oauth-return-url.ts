/** Only app-origin return locations may receive a completed OAuth flow. */
export function getSafeOAuthReturnUrl({
  candidate,
  appUrl,
}: {
  candidate: string;
  appUrl: string;
}): string | null {
  try {
    const url = new URL(candidate);
    const app = new URL(appUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.origin !== app.origin || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}
