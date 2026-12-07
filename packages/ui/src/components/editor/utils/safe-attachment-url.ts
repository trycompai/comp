const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Returns the URL only when it is an absolute http(s) URL, else null.
 * Attachment URLs come from document content, which a user can paste or store,
 * so a `javascript:` or `data:` URL must never reach `window.open`, `fetch` or `<img src>`.
 */
export function toSafeAttachmentUrl(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null;
  try {
    return ALLOWED_PROTOCOLS.has(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
}
