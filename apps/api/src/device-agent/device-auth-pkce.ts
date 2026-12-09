import { createHash, timingSafeEqual } from 'node:crypto';

/** RFC 7636 S256: base64url(sha256(verifier)), 43 characters. */
export const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** RFC 7636 verifier alphabet and length. */
export const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

export function codeChallengeFor(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/**
 * True when `verifier` hashes to the challenge the agent sent when it started
 * the sign-in. The verifier never leaves the agent until the exchange, so a
 * code captured from the browser redirect cannot be redeemed without it.
 */
export function verifierMatchesChallenge({
  verifier,
  challenge,
}: {
  verifier: string;
  challenge: string | undefined;
}): boolean {
  if (!challenge || !CODE_VERIFIER_PATTERN.test(verifier)) return false;
  const expected = Buffer.from(challenge);
  const actual = Buffer.from(codeChallengeFor(verifier));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
