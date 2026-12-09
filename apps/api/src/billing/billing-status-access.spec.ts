jest.mock('../auth/app-access', () => ({
  resolveRolePermissions: jest.fn(async (_orgId: string, roles: string[]) => {
    if (roles.includes('owner')) {
      return {
        organization: ['read', 'update'],
        member: ['read'],
        pentest: ['read'],
      };
    }
    return { organization: ['read'] };
  }),
  permissionsGrant: (
    permissions: Record<string, string[]>,
    resource: string,
    action: string,
  ) => permissions[resource]?.includes(action) ?? false,
}));
jest.mock('../auth/service-token.config', () => ({
  resolveServiceByName: jest.fn(),
}));

import type { AuthContext } from '../auth/types';
import { filterBillingStatusForCaller } from './billing-status-access';
import type { BillingStatus } from './billing.types';

const usageRow = {
  skuKey: 'sku',
  status: 'Created',
  billingType: 'Included',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  subscriptionRemaining: 1,
  subscriptionIncluded: 3,
  subscriptionPeriodEnd: null,
};

const status: BillingStatus = {
  hasBilling: true,
  hasPaymentMethod: true,
  setupAt: null,
  usage: { backgroundChecks: 1, penetrationTests: 1 },
  preferences: {
    companyName: 'Acme',
    billingEmail: 'billing@acme.test',
  } as BillingStatus['preferences'],
  trialEligibility: { pentest: false, background_check: false },
  usageRows: [
    { ...usageRow, id: 'bcr_1', service: 'Background Check', details: 'Ada (ada@x.test)' },
    { ...usageRow, id: 'run_1', service: 'Penetration Test', details: 'prov_run_1' },
  ],
  subscriptions: [
    {
      skuKey: 'pentest_monthly_1',
      status: 'active',
      includedQuantity: 1,
      usedQuantity: 0,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    },
  ],
  creditBalances: [{ productKey: 'pentest', balance: 2 }],
  invoices: [{ id: 'in_1' }] as BillingStatus['invoices'],
};

function context(overrides: Partial<AuthContext>): AuthContext {
  return {
    organizationId: 'org_1',
    authType: 'session',
    isApiKey: false,
    isPlatformAdmin: false,
    userRoles: [],
    ...overrides,
  };
}

describe('filterBillingStatusForCaller', () => {
  it.each([
    ['session with organization:read only', context({ userRoles: ['auditor'] })],
    [
      'API key with organization:read only',
      context({
        authType: 'api-key',
        isApiKey: true,
        apiKeyScopes: ['organization:read'],
      }),
    ],
  ])('strips protected sections for a %s', async (_label, authContext) => {
    const result = await filterBillingStatusForCaller({ status, authContext });

    expect(result.preferences).toBeNull();
    expect(result.invoices).toEqual([]);
    expect(result.usageRows).toEqual([]);
    expect(result.subscriptions).toEqual(status.subscriptions);
    expect(result.creditBalances).toEqual(status.creditBalances);
  });

  it('keeps every section for a caller with the protecting permissions', async () => {
    const result = await filterBillingStatusForCaller({
      status,
      authContext: context({ userRoles: ['owner'] }),
    });

    expect(result).toEqual(status);
  });

  it('keeps only the usage rows the API key scopes allow', async () => {
    const result = await filterBillingStatusForCaller({
      status,
      authContext: context({
        authType: 'api-key',
        isApiKey: true,
        apiKeyScopes: ['organization:read', 'pentest:read'],
      }),
    });

    expect(result.usageRows.map((row) => row.id)).toEqual(['run_1']);
    expect(result.invoices).toEqual([]);
  });
});
