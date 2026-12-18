export function parseLinkHeader(header: string | null): { next?: string } {
  if (!header) return {};
  const links: { next?: string } = {};
  for (const part of header.split(/,(?=\s*<)/)) {
    const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (match && match[2] === 'next') {
      links.next = match[1];
    }
  }
  return links;
}

/**
 * Resolves a next-page URL taken from a provider response (a full-URL cursor
 * or a `Link` next URL). The connection's credentials ride along on that
 * request, so it must stay on the origin the first page was sent to.
 */
export function resolveNextPageUrl({ next, current }: { next: string; current: string }): string {
  const nextUrl = new URL(next, current);
  const currentOrigin = new URL(current).origin;
  if (nextUrl.origin !== currentOrigin) {
    throw new Error(
      `Refusing to follow a pagination URL from ${currentOrigin} to another origin (${nextUrl.origin})`,
    );
  }
  return nextUrl.toString();
}
