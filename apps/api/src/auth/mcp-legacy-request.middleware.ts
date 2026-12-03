import express from 'express';
import type { NextFunction, Request, Response } from 'express';

/**
 * Keeps the 1.6 hosted-MCP request surface working on 1.7.
 *
 * 1.6 served the OAuth endpoints under `/api/auth/mcp/*`; 1.7 serves them under
 * `/api/auth/oauth2/*` and registers nothing at the old paths, so every Gram
 * request would 404. A rewrite, not a redirect: the OAuth `state` round-trip and
 * the cookies must survive, and a 302 would drop a POST body.
 *
 * Two request shapes 1.7 rejects are repaired on the way:
 *
 * 1. JSON bodies on the token endpoint. 1.7 declares
 *    `allowedMediaTypes: ["application/x-www-form-urlencoded"]`
 *    (@better-auth/oauth-provider 1.7.7 dist/authorize-K1WHCNih.mjs:4607) and
 *    better-call answers 415 for anything else. 1.6 accepted JSON.
 *    The body is parsed here and the content type rewritten, so better-call
 *    re-serialises `req.body` as a form body (better-call 1.4.0
 *    dist/adapters/node/request.mjs, `serializeParsedBody`).
 *
 * 2. `client_secret_post`. 1.7 resolves the client's registered method and
 *    refuses the other one (`validateClientCredentials` in
 *    dist/utils-D6Hp4Qd_.mjs:645-646), and the migrated 1.6 client is
 *    registered `client_secret_basic` because 1.6 rows never recorded a method.
 *    1.6 accepted both, so a body-supplied secret is moved into a Basic header
 *    here (RFC 6749 §2.3.1 encoding, which is what better-auth decodes). The
 *    secret is still verified against the same stored value.
 */

export const AUTH_BASE_PATH = '/api/auth';
export const OAUTH2_TOKEN_PATH = `${AUTH_BASE_PATH}/oauth2/token`;

/** Old MCP endpoint → the 1.7 endpoint that now serves it. Exact matches only. */
const LEGACY_REWRITES: Readonly<Record<string, string>> = {
  [`${AUTH_BASE_PATH}/mcp/authorize`]: `${AUTH_BASE_PATH}/oauth2/authorize`,
  [`${AUTH_BASE_PATH}/mcp/token`]: OAUTH2_TOKEN_PATH,
  [`${AUTH_BASE_PATH}/mcp/register`]: `${AUTH_BASE_PATH}/oauth2/register`,
  [`${AUTH_BASE_PATH}/mcp/userinfo`]: `${AUTH_BASE_PATH}/oauth2/userinfo`,
};

const BODY_LIMIT = '64kb';
const formParser = express.urlencoded({ extended: false, limit: BODY_LIMIT });
const jsonParser = express.json({ limit: BODY_LIMIT });

/** The 1.7 path a legacy request must be served by, or null. */
export function resolveLegacyRewrite({
  path,
}: {
  path: string;
}): string | null {
  const normalized = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return LEGACY_REWRITES[normalized] ?? null;
}

/** RFC 6749 §2.3.1: each half form-urlencoded, then base64'd. */
export function basicAuthorizationHeader({
  clientId,
  clientSecret,
}: {
  clientId: string;
  clientSecret: string;
}): string {
  const encoded = `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`;
  return `Basic ${Buffer.from(encoded, 'utf8').toString('base64')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Present a body-supplied client secret as `client_secret_basic` and make the
 * body acceptable to 1.7. Mutates `req` in place; returns true when it changed
 * anything.
 */
export function applyLegacyTokenRequestCompat({
  req,
}: {
  req: Request;
}): boolean {
  const body: unknown = req.body;
  if (!isRecord(body)) return false;
  let changed = false;

  const hasAuthorizationHeader =
    typeof req.headers.authorization === 'string' &&
    req.headers.authorization.length > 0;
  const clientId = nonEmptyString(body['client_id']);
  const clientSecret = nonEmptyString(body['client_secret']);
  if (!hasAuthorizationHeader && clientId !== null && clientSecret !== null) {
    req.headers.authorization = basicAuthorizationHeader({
      clientId,
      clientSecret,
    });
    // better-auth rejects a request that presents two authentication methods.
    delete body['client_secret'];
    changed = true;
  }

  if ((req.headers['content-type'] ?? '').toLowerCase().includes('json')) {
    req.headers['content-type'] = 'application/x-www-form-urlencoded';
    delete req.headers['content-length'];
    changed = true;
  }

  return changed;
}

function withParsedBody({
  req,
  res,
  next,
  mutate,
}: {
  req: Request;
  res: Response;
  next: NextFunction;
  mutate: () => void;
}): void {
  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  const parser = contentType.includes('application/json')
    ? jsonParser
    : contentType.includes('application/x-www-form-urlencoded')
      ? formParser
      : null;
  if (parser === null) {
    next();
    return;
  }
  parser(req, res, (error?: unknown) => {
    if (error) {
      next(error);
      return;
    }
    // Runs off the parser's stream callbacks, outside Express's own try/catch.
    try {
      mutate();
    } catch (mutationError: unknown) {
      next(mutationError);
      return;
    }
    next();
  });
}

/**
 * Express middleware, mounted before the better-auth handler: rewrite the 1.6
 * MCP paths and repair the 1.6 token-request shapes.
 */
export function mcpLegacyRequestCompat(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const target = resolveLegacyRewrite({ path: req.path });
  const path = target ?? req.path;
  if (target !== null) {
    // Take the query from the `?`: for an absolute-form request target
    // `req.path` is only part of `req.url`.
    const queryIndex = req.url.indexOf('?');
    const query = queryIndex === -1 ? '' : req.url.slice(queryIndex);
    req.url = `${target}${query}`;
  }

  if (req.method !== 'POST' || path !== OAUTH2_TOKEN_PATH) {
    next();
    return;
  }

  withParsedBody({
    req,
    res,
    next,
    mutate: () => void applyLegacyTokenRequestCompat({ req }),
  });
}
