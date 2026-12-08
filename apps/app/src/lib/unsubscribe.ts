import { createHmac, timingSafeEqual } from 'node:crypto';

const UNSUBSCRIBE_SECRET = process.env.UNSUBSCRIBE_SECRET || process.env.AUTH_SECRET;

/**
 * Generate a secure unsubscribe token for an email address
 */
export function generateUnsubscribeToken(email: string): string {
  if (!UNSUBSCRIBE_SECRET) {
    throw new Error('UNSUBSCRIBE_SECRET or AUTH_SECRET environment variable must be set');
  }
  const hmac = createHmac('sha256', UNSUBSCRIBE_SECRET);
  hmac.update(email);
  return hmac.digest('base64url');
}

/**
 * Verify an unsubscribe token matches an email address
 */
export function verifyUnsubscribeToken(email: string, token: string): boolean {
  const expected = Buffer.from(generateUnsubscribeToken(email));
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
