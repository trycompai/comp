jest.mock('@db', () => ({
  db: { organizationRole: { findMany: jest.fn().mockResolvedValue([]) } },
}));

jest.mock('@trycompai/auth', () => ({
  BUILT_IN_ROLE_PERMISSIONS: {
    admin: { task: ['read', 'update'], secret: ['read'] },
    employee: { task: ['read'] },
  },
}));

import type { AuthContext } from '../../auth/types';
import { canReadSecrets } from './can-read-secrets';

const base: AuthContext = {
  organizationId: 'org_1',
  authType: 'session',
  isApiKey: false,
  isPlatformAdmin: false,
  userRoles: [],
};

describe('canReadSecrets', () => {
  it('grants an admin', async () => {
    expect(await canReadSecrets({ ...base, userRoles: ['admin'] })).toBe(true);
  });

  it('refuses a role with no secret:read', async () => {
    expect(await canReadSecrets({ ...base, userRoles: ['employee'] })).toBe(
      false,
    );
  });

  it('refuses an API key scoped to task:update only', async () => {
    expect(
      await canReadSecrets({
        ...base,
        authType: 'api-key',
        isApiKey: true,
        apiKeyScopes: ['task:update'],
      }),
    ).toBe(false);
  });

  it('grants an API key scoped to secret:read', async () => {
    expect(
      await canReadSecrets({
        ...base,
        authType: 'api-key',
        isApiKey: true,
        apiKeyScopes: ['task:update', 'secret:read'],
      }),
    ).toBe(true);
  });
});
