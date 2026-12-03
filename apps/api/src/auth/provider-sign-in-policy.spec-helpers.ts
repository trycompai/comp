// Fixtures shared by the provider sign-in policy specs. Each spec registers its
// own `jest.mock` calls, because jest hoists them above the imports of the file
// that makes them — a helper cannot do it for the spec that requires it.

export interface StockUserInfo {
  user: {
    id?: string;
    email?: string | null;
    emailVerified: boolean;
  };
  data: unknown;
}

export function stockResult({
  email,
  emailVerified,
  id,
  data = { raw: true },
}: {
  email: string | null;
  emailVerified: boolean;
  id?: string;
  data?: unknown;
}): StockUserInfo {
  return { user: { id, email, emailVerified }, data };
}

export function fakeIdToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.signature`;
}
