/**
 * Stub for @better-auth/oauth-provider in Jest.
 *
 * The package is ESM-only (`"type": "module"`), so requiring it from a CJS Jest
 * run throws "Cannot use import statement outside a module". Only
 * verifyOAuthQueryParams is imported by application code
 * (apps/api/src/auth/oauth-consent.ts); the test that exercises it replaces it
 * with its own jest.mock factory.
 */
export const verifyOAuthQueryParams = jest
  .fn<Promise<boolean>, [string, string]>()
  .mockResolvedValue(false);
