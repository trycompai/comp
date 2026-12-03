import { createHash } from 'node:crypto';
import { db } from '@db';

/**
 * Lets a magic link minted by a 1.6 pod be verified by a 1.7 pod.
 *
 * WHY THIS EXISTS
 * ---------------
 * Both versions hash the token the same way — `storeToken: 'hashed'`,
 * better-auth's `defaultKeyHasher` = `base64url-nopad(SHA-256(token))`
 * (`better-auth/dist/plugins/magic-link/utils.mjs`) — but they disagree on the
 * verification identifier:
 *
 *   - 1.6 stored the bare hash,
 *   - 1.7 stores `magic-link:<hash>`
 *     (`better-auth/dist/plugins/magic-link/index.mjs:39`, `:92`, `:170`).
 *
 * They also disagree on the row's value: 1.6 stored `{email, name?}`, while 1.7
 * parses `{type: "magic-link", email, name?}` with a STRICT schema
 * (`index.mjs:26-31`) and answers INVALID_TOKEN for a legacy value even when the
 * identifier is right.
 *
 * A link is good for an hour, and a rolling deploy is exactly the window where
 * one is in someone's inbox: they request it on a 1.6 pod and click it when the
 * request lands on a 1.7 pod. The fix is a one-row adoption, not a second lookup
 * path: when the prefixed identifier is absent and the bare-hash row exists,
 * rename that row in place before the handler runs. Everything downstream —
 * atomic consume, expiry, single use — then behaves exactly as it does for a
 * 1.7-issued link.
 *
 * WHY THIS DOES NOT REOPEN THE 1.7.7 ADVISORY
 * -------------------------------------------
 * GHSA-965c ("OAuth state can be used as a Magic Link") was reachable because a
 * value minted for one flow could be presented as a magic-link token. Two
 * properties keep this hook out of that: with `storeToken: 'hashed'` the lookup
 * is by SHA-256 of the token the caller just presented, so the row can only be
 * found by whoever already holds that token; and the other verification
 * producers key their rows by values this digest cannot be — 1.6 stored OAuth
 * state under a random 32-character identifier (encrypted in the cookie), MCP
 * codes under their own random value, never under a hash of a caller-supplied
 * token. The adoption also keeps the `type: "magic-link"` discriminator the fix
 * added, so the row still goes through 1.7's strict parser, and it never
 * replaces an existing 1.7 row.
 *
 * THE OTHER DIRECTION IS NOT POSSIBLE FROM HERE
 * ---------------------------------------------
 * A link minted by a 1.7 pod does not verify on a 1.6 pod, which looks up the
 * bare hash. Nothing in this code runs on the 1.6 side, and the only lever left —
 * writing a second, bare-hash row when 1.7 issues a link — would put two live
 * rows behind one token for an hour. The pod a user lands on is the one that has
 * to read the row, and 1.6 pods are gone within one deploy.
 */

/** better-auth's `defaultKeyHasher`, reimplemented so no ESM import is needed. */
export function hashMagicLinkToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/** `magic-link:<hash>` in 1.7; the bare `<hash>` in 1.6. */
export const MAGIC_LINK_IDENTIFIER_PREFIX = 'magic-link:';

/** Path as better-auth sees it — relative to the `/api/auth` base path. */
export const MAGIC_LINK_VERIFY_PATH = '/magic-link/verify';

export function magicLinkIdentifiers(
  token: string,
): Readonly<{ current: string; legacy: string }> {
  const hashed = hashMagicLinkToken(token);
  return {
    current: `${MAGIC_LINK_IDENTIFIER_PREFIX}${hashed}`,
    legacy: hashed,
  };
}

/**
 * The two verification-delegate methods this module calls, and nothing else, so
 * a real Prisma delegate satisfies it structurally and a test double needs no
 * cast. `id` is required on the legacy lookup because the adoption commits it to
 * `updateMany`.
 */
export interface MagicLinkVerificationStore {
  verification: {
    findFirst: (args: {
      where: { identifier: string; expiresAt?: { gt: Date } };
      orderBy: { createdAt: 'desc' };
      select: { id?: true; value?: true };
    }) => PromiseLike<{ id?: string; value?: string } | null>;
    /**
     * Re-key a row, guarded on the identifier that named it. A no-op when the
     * row is already gone — see adoptLegacyMagicLinkVerification.
     */
    updateMany: (args: {
      where: { id: string; identifier: string };
      data: { identifier: string; value: string };
    }) => PromiseLike<{ count: number }>;
  };
}

export type MagicLinkAdoption = 'current' | 'adopted' | 'absent';

const MAGIC_LINK_VALUE_KEYS: ReadonlySet<string> = new Set(['email', 'name']);

/**
 * 1.6 stored exactly `{email, name?}`. Returns the 1.7 value for a legacy
 * record, or null when nothing needs to change — already-current, unparseable,
 * or carrying a key 1.6 never wrote. Never invent an email: an unparseable row
 * must keep failing rather than adopt a different user.
 */
export function toCurrentMagicLinkValue(value: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (record.type === 'magic-link') return null;
  if (!Object.keys(record).every((key) => MAGIC_LINK_VALUE_KEYS.has(key))) {
    return null;
  }
  const email = record.email;
  if (typeof email !== 'string' || email.length === 0) return null;
  const name = record.name;
  if (name !== undefined && typeof name !== 'string') return null;
  return JSON.stringify({
    type: 'magic-link',
    email,
    ...(typeof name === 'string' ? { name } : {}),
  });
}

/**
 * Re-keys a 1.6 magic-link verification row to the 1.7 identifier and value, if
 * that is what this token needs. A no-op for every other case, so it is safe to
 * call on every verify request.
 */
export async function adoptLegacyMagicLinkVerification({
  token,
  database = db,
}: {
  token: string;
  database?: MagicLinkVerificationStore;
}): Promise<MagicLinkAdoption> {
  const identifiers = magicLinkIdentifiers(token);

  // findFirst, not findUnique: `verification.identifier` has no unique
  // constraint, so every caller orders by createdAt desc, as better-auth's
  // findVerificationValue does.
  const current = await database.verification.findFirst({
    where: { identifier: identifiers.current },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (current !== null) return 'current';

  // Expired rows are left alone: the handler would reject them anyway, and
  // re-keying one would only rewrite a row nobody can use.
  const legacy = await database.verification.findFirst({
    where: {
      identifier: identifiers.legacy,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, value: true },
  });
  if (legacy === null || legacy.id === undefined) return 'absent';

  const value =
    legacy.value === undefined ? null : toCurrentMagicLinkValue(legacy.value);
  // Only the exact 1.6 shape is adopted. Re-keying anything else would move a
  // row written for another purpose into the magic-link namespace, and the
  // strict parser would reject it anyway: leave it where it is.
  if (value === null) return 'absent';

  // updateMany, not update: a verify request racing this one may have consumed
  // the row between the read above and here, and `update` would then throw
  // P2025 out of the before hook — a 500 where the caller should see the
  // ordinary "invalid link". Guarded on the legacy identifier, so it is a no-op
  // when the row is gone or already re-keyed.
  await database.verification.updateMany({
    where: { id: legacy.id, identifier: identifiers.legacy },
    data: { identifier: identifiers.current, value },
  });
  return 'adopted';
}

/**
 * The parts of better-auth's endpoint context this hook reads. Structural so
 * the module stays loadable by jest (better-auth is ESM-only) and a real
 * `GenericEndpointContext` is still assignable.
 */
export interface MagicLinkVerifyContext {
  path: string;
  query?: unknown;
}

function readQueryToken(query: unknown): string | null {
  if (typeof query !== 'object' || query === null) return null;
  const token = Reflect.get(query, 'token');
  return typeof token === 'string' && token.length > 0 ? token : null;
}

/**
 * Call from the global `hooks.before` middleware: adopts a pending 1.6 magic
 * link for `/magic-link/verify` and does nothing for every other path.
 */
export async function adoptLegacyMagicLink(
  ctx: MagicLinkVerifyContext,
): Promise<void> {
  if (ctx.path !== MAGIC_LINK_VERIFY_PATH) return;
  const token = readQueryToken(ctx.query);
  if (token === null) return;
  await adoptLegacyMagicLinkVerification({ token });
}
