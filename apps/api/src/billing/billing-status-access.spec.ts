jest.mock('better-auth/plugins/access', () => ({
  createAccessControl: () => ({
    newRole: (statements: Record<string, readonly string[]>) => ({
      statements,
    }),
  }),
}));
jest.mock('better-auth/plugins/organization/access', () => ({
  defaultStatements: {},
  ownerAc: { statements: {} },
  adminAc: { statements: {} },
}));
jest.mock('@trycompai/auth', () => {
  const permissions = jest.requireActual<{
    BUILT_IN_ROLE_PERMISSIONS: Record<string, Record<string, string[]>>;
  }>('../../../../packages/auth/src/permissions');
  return { BUILT_IN_ROLE_PERMISSIONS: permissions.BUILT_IN_ROLE_PERMISSIONS };
});
jest.mock('@db', () => ({
  db: {
    organizationRole: {
      findMany: jest.fn(async (args: { where: { name: { in: string[] } } }) =>
        args.where.name.in.includes('billing-viewer')
          ? [{ permissions: { organization: ['read'] } }]
          : [],
      ),
    },
  },
}));
jest.mock('../auth/service-token.config', () => ({
  resolveServiceByName: jest.fn(),
}));
jest.mock('../auth/hybrid-auth.guard', () => ({ HybridAuthGuard: class {} }));
jest.mock('../auth/permission.guard', () => ({ PermissionGuard: class {} }));
jest.mock('./billing.service', () => ({ BillingService: class {} }));
jest.mock('./billing-webhook.service', () => ({
  BillingWebhookService: class {},
}));
jest.mock('../background-checks/background-check-billing.service', () => ({
  BackgroundCheckBillingService: class {},
}));

import { BUILT_IN_ROLE_PERMISSIONS } from '@trycompai/auth';
import { BackgroundCheckBillingController } from '../background-checks/background-check-billing.controller';
import type { AuthContext } from '../auth/types';
import { BillingController } from './billing.controller';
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
    [
      'session with organization:read only',
      context({ userRoles: ['billing-viewer'] }),
    ],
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

  it('gives an auditor the usage rows but not the billing profile or invoices', async () => {
    expect(BUILT_IN_ROLE_PERMISSIONS.auditor.member).toContain('read');
    expect(BUILT_IN_ROLE_PERMISSIONS.auditor.pentest).toContain('read');
    expect(BUILT_IN_ROLE_PERMISSIONS.auditor.organization).not.toContain(
      'update',
    );

    const result = await filterBillingStatusForCaller({
      status,
      authContext: context({ userRoles: ['auditor'] }),
    });

    expect(result.preferences).toBeNull();
    expect(result.invoices).toEqual([]);
    expect(result.usageRows.map((row) => row.id)).toEqual(['bcr_1', 'run_1']);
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

describe.each([
  [
    'billing',
    (getStatus: jest.Mock) =>
      new BillingController({ getStatus } as never, {} as never),
  ],
  [
    'background-check billing',
    (getStatus: jest.Mock) =>
      new BackgroundCheckBillingController({ getStatus } as never),
  ],
])('%s status endpoint', (_name, build) => {
  it('filters the status for an auditor', async () => {
    const getStatus = jest.fn().mockResolvedValue(status);
    const controller = build(getStatus);

    const result = await controller.getStatus(
      'org_1',
      context({ userRoles: ['auditor'] }),
    );

    expect(getStatus).toHaveBeenCalledWith('org_1');
    expect(result.preferences).toBeNull();
    expect(result.invoices).toEqual([]);
    expect(result.usageRows).toHaveLength(2);
  });

  it('returns the full status to an owner', async () => {
    const controller = build(jest.fn().mockResolvedValue(status));

    const result = await controller.getStatus(
      'org_1',
      context({ userRoles: ['owner'] }),
    );

    expect(result).toEqual(status);
  });
});
