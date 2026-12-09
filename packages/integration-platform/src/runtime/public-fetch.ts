import type { Agent } from 'undici';
import { assertPublicDestination, BlockedDestinationError, loadGuard } from './public-destination';

export { BlockedDestinationError } from './public-destination';

/**
 * Integration requests go to hosts that tenants partly choose (base URLs from
 * credentials or variables) and follow URLs that providers return. None of
 * them may reach the private network the API and Trigger.dev workers run in,
 * so every request the integration runtime makes goes through `fetchPublic`.
 * Redirects are followed here one validated hop at a time.
 */

export class CrossOriginRedirectError extends Error {
  readonly code = 'ERR_CROSS_ORIGIN_REDIRECT';

  constructor({ from, to }: { from: string; to: string }) {
    super(`Refusing to follow a redirect from ${from} to another origin (${to})`);
    this.name = 'CrossOriginRedirectError';
  }
}

function findBlockedDestination(error: unknown, depth = 0): BlockedDestinationError | undefined {
  if (error instanceof BlockedDestinationError) return error;
  if (!error || typeof error !== 'object' || depth > 5) return undefined;
  return findBlockedDestination((error as { cause?: unknown }).cause, depth + 1);
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;
/** The only headers kept when a redirect leaves the origin; credentials ride in headers of any name. */
const CROSS_ORIGIN_KEPT_HEADERS = new Set([
  'accept',
  'accept-language',
  'content-type',
  'user-agent',
]);

function isHttpsUpgrade({ from, to }: { from: URL; to: URL }): boolean {
  return (
    from.protocol === 'http:' &&
    to.protocol === 'https:' &&
    to.hostname === from.hostname &&
    from.port === '' &&
    to.port === ''
  );
}

/**
 * `fetch` restricted to public http(s) destinations.
 *
 * A redirect to another origin is refused by default, because the request
 * carries the connection's credentials. `allowCrossOriginRedirect` (used for
 * the `fetch` a `code` step calls, whose headers this runtime does not own)
 * follows it after dropping every header that could hold a credential.
 */
export async function fetchPublic({
  input,
  init,
  allowCrossOriginRedirect = false,
}: {
  input: string | URL | Request;
  init?: RequestInit;
  allowCrossOriginRedirect?: boolean;
}): Promise<Response> {
  if (input instanceof Request) {
    const body = input.body ? await input.arrayBuffer() : undefined;
    init = { method: input.method, headers: input.headers, redirect: input.redirect, body, ...init };
    input = input.url;
  }
  let url = new URL(String(input));
  const guard = loadGuard();
  await assertPublicDestination({ url, guard });

  let method = (init?.method ?? 'GET').toUpperCase();
  let nextInit: RequestInit = init ?? {};

  for (let redirects = 0; ; redirects++) {
    // `dispatcher` is a Node fetch option missing from the DOM RequestInit type.
    const hopInit: RequestInit & { dispatcher: Agent } = {
      ...nextInit,
      redirect: 'manual',
      dispatcher: guard.dispatcher,
    };
    let response: Response;
    try {
      response = await fetch(url.toString(), hopInit);
    } catch (error) {
      // Node wraps a connection the lookup refused in `TypeError: fetch failed`;
      // throw the block itself so retry logic does not treat it as a network error.
      throw findBlockedDestination(error) ?? error;
    }
    const location = response.headers.get('location');
    if (!REDIRECT_STATUSES.has(response.status) || !location || init?.redirect === 'manual') {
      return response;
    }
    await response.body?.cancel();
    if (init?.redirect === 'error') throw new TypeError(`Unexpected redirect to ${location}`);
    if (redirects >= MAX_REDIRECTS) throw new TypeError('Too many redirects');

    const target = new URL(location, url);
    const crossOrigin = target.origin !== url.origin && !isHttpsUpgrade({ from: url, to: target });
    if (crossOrigin && !allowCrossOriginRedirect) {
      throw new CrossOriginRedirectError({ from: url.origin, to: target.origin });
    }
    await assertPublicDestination({ url: target, guard });

    let headers = new Headers(nextInit.headers);
    let body = nextInit.body;
    if (
      (response.status === 303 && method !== 'HEAD') ||
      ((response.status === 301 || response.status === 302) && method === 'POST')
    ) {
      method = 'GET';
      body = undefined;
      for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language']) {
        headers.delete(name);
      }
    }
    if (crossOrigin) {
      const kept = new Headers();
      headers.forEach((value, name) => {
        if (CROSS_ORIGIN_KEPT_HEADERS.has(name)) kept.set(name, value);
      });
      headers = kept;
    }
    url = target;
    nextInit = { ...nextInit, method, headers, body };
  }
}

/** A drop-in `fetch` for `code` steps that applies the same destination policy. */
export const publicFetch = (input: string | URL | Request, init?: RequestInit) =>
  fetchPublic({ input, init, allowCrossOriginRedirect: true });
