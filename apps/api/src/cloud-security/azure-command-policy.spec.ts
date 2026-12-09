import {
  armTarget,
  azureCreatedResource,
  checkAzureStepPolicy,
} from './azure-command-policy';
import type { CloudApiStep } from './cloud-remediation-plan';
import { observedState } from './cloud-request-body';

const SUB = '11111111-1111-1111-1111-111111111111';
const OTHER_SUB = '22222222-2222-2222-2222-222222222222';
const scope = { subscriptionIds: new Set([SUB]) };
const ARM = `https://management.azure.com/subscriptions/${SUB}`;
const RG = `${ARM}/resourceGroups/prod`;

function step(
  method: CloudApiStep['method'],
  url: string,
  body?: Record<string, unknown>,
): CloudApiStep {
  return { method, url, body, purpose: 'test' };
}

const check = (
  s: CloudApiStep,
  phase: 'read' | 'fix' | 'rollback',
  created?: Set<string>,
  observed?: Map<string, unknown>,
) => checkAzureStepPolicy({ step: s, phase, scope, created, observed });

/** What a read step of `url` returned. */
const readOf = (url: string, response: unknown) =>
  observedState([{ url, response }]);

const NSG_RULE = `${RG}/providers/Microsoft.Network/networkSecurityGroups/web/securityRules/ssh?api-version=2023-11-01`;
const STORAGE = `${RG}/providers/Microsoft.Storage/storageAccounts/acmedata?api-version=2023-05-01`;

describe('armTarget', () => {
  it('finds the last provider resource type, including extension resources', () => {
    expect(
      armTarget(
        `/subscriptions/${SUB}/resourceGroups/prod/providers/Microsoft.Sql/servers/db/providers/Microsoft.Insights/diagnosticSettings/compai-diag`,
      ),
    ).toEqual({
      subscriptionId: SUB,
      type: 'microsoft.insights/diagnosticsettings',
      name: 'compai-diag',
      collection: false,
    });
    expect(
      armTarget(`/subscriptions/${SUB}/resourcegroups/compai-security`),
    ).toMatchObject({
      type: 'resourcegroups',
      name: 'compai-security',
    });
  });
});

describe('checkAzureStepPolicy', () => {
  // The fixes the Azure prompt (azure-ai-remediation.prompt.ts) teaches the
  // model must keep passing.
  it.each([
    [
      'Key Vault soft delete and purge protection',
      step(
        'PATCH',
        `${RG}/providers/Microsoft.KeyVault/vaults/kv?api-version=2023-07-01`,
        { properties: { enableSoftDelete: true, enablePurgeProtection: true } },
      ),
    ],
    [
      'Key Vault network ACLs',
      step(
        'PATCH',
        `${RG}/providers/Microsoft.KeyVault/vaults/kv?api-version=2023-07-01`,
        { properties: { networkAcls: { defaultAction: 'Deny' } } },
      ),
    ],
    [
      'storage HTTPS-only and TLS 1.2',
      step('PATCH', STORAGE, {
        properties: {
          supportsHttpsTrafficOnly: true,
          minimumTlsVersion: 'TLS1_2',
          allowBlobPublicAccess: false,
        },
      }),
    ],
    [
      'SQL auditing',
      step(
        'PATCH',
        `${RG}/providers/Microsoft.Sql/servers/db/auditingSettings/default?api-version=2021-11-01`,
        { properties: { state: 'Enabled' } },
      ),
    ],
    [
      'SQL TDE',
      step(
        'PATCH',
        `${RG}/providers/Microsoft.Sql/servers/db/databases/app/transparentDataEncryption/current?api-version=2021-11-01`,
        { properties: { state: 'Enabled' } },
      ),
    ],
    [
      'subscription diagnostic settings',
      step(
        'PUT',
        `${ARM}/providers/Microsoft.Insights/diagnosticSettings/compai-activity?api-version=2021-05-01-preview`,
        {
          properties: {
            workspaceId: `/subscriptions/${SUB}/resourceGroups/compai-security/providers/Microsoft.OperationalInsights/workspaces/compai-security-logs-abcd`,
            logs: [{ category: 'Administrative', enabled: true }],
          },
        },
      ),
    ],
    [
      'an NSG rule narrowed to a private range',
      step('PUT', NSG_RULE, {
        properties: {
          access: 'Allow',
          direction: 'Inbound',
          protocol: 'Tcp',
          sourceAddressPrefix: '10.0.0.0/16',
          destinationPortRange: '22',
          priority: 100,
        },
      }),
    ],
    [
      'AKS auto-upgrade and Azure Policy',
      step(
        'PATCH',
        `${RG}/providers/Microsoft.ContainerService/managedClusters/aks?api-version=2024-01-01`,
        {
          properties: {
            autoUpgradeProfile: { upgradeChannel: 'stable' },
            addonProfiles: { azurePolicy: { enabled: true } },
          },
        },
      ),
    ],
    [
      'container registry admin user off',
      step(
        'PATCH',
        `${RG}/providers/Microsoft.ContainerRegistry/registries/acr?api-version=2023-11-01-preview`,
        {
          properties: { adminUserEnabled: false, publicNetworkAccess: 'Disabled' },
        },
      ),
    ],
    [
      'Cosmos DB local auth off',
      step(
        'PATCH',
        `${RG}/providers/Microsoft.DocumentDB/databaseAccounts/cosmos?api-version=2024-02-15-preview`,
        { properties: { publicNetworkAccess: 'Disabled', disableLocalAuth: true } },
      ),
    ],
  ])('allows the documented fix: %s', (_, s) => {
    expect(check(s, 'fix')).toBeNull();
  });

  it.each([
    ['PUT', NSG_RULE],
    ['PATCH', STORAGE],
  ] as const)('refuses a %s fix with no body', (method, url) => {
    expect(check(step(method, url), 'fix')).toMatch(
      /must send the resource in body/,
    );
    expect(check(step(method, url, {}), 'fix')).toMatch(
      /must send the resource in body/,
    );
  });

  it('allows reads in the connected subscription only', () => {
    expect(check(step('GET', STORAGE), 'read')).toBeNull();
    expect(
      check(
        step(
          'GET',
          `https://management.azure.com/subscriptions/${OTHER_SUB}/resourcegroups`,
        ),
        'read',
      ),
    ).toMatch(/not a connected Azure subscription/);
    expect(
      check(step('GET', 'https://graph.microsoft.com/v1.0/users'), 'read'),
    ).toMatch(/management\.azure\.com/);
    expect(
      check(step('POST', `${STORAGE.split('?')[0]}/listKeys`), 'read'),
    ).toMatch(/not a read-only request/);
  });

  it('refuses an explicit port or user info on the ARM host', () => {
    for (const host of [
      'management.azure.com:8443',
      'user:pass@management.azure.com',
      'user@management.azure.com',
    ]) {
      const url = STORAGE.replace('management.azure.com', host);
      expect(check(step('GET', url), 'read')).toMatch(
        /only https:\/\/management\.azure\.com/,
      );
    }
  });

  it('refuses role assignments in fix and rollback', () => {
    const grant = step(
      'PUT',
      `${ARM}/providers/Microsoft.Authorization/roleAssignments/0000?api-version=2022-04-01`,
      { properties: { roleDefinitionId: 'owner', principalId: 'attacker' } },
    );
    expect(check(grant, 'fix')).toMatch(/not an allowed fix request/);
    expect(check(grant, 'rollback')).toMatch(/not an allowed rollback request/);
  });

  it('refuses resource provider registration', () => {
    expect(
      check(
        step(
          'POST',
          `${ARM}/providers/Microsoft.Insights/register?api-version=2021-04-01`,
        ),
        'fix',
      ),
    ).toMatch(/not an allowed fix request/);
  });

  it('only lets rollback delete resources the fix created', () => {
    const rgUrl = (name: string) =>
      `${ARM}/resourcegroups/${name}?api-version=2021-04-01`;
    const deleteRg = (name: string) => step('DELETE', rgUrl(name));
    const created = new Set(
      ['compai-security', 'prod'].map(
        (name) =>
          azureCreatedResource(
            step('PUT', rgUrl(name), { location: 'eastus' }),
          ) ?? '',
      ),
    );
    expect(check(deleteRg('compai-security'), 'rollback', created)).toBeNull();
    expect(check(deleteRg('prod'), 'rollback', created)).toMatch(/compai-/);
    expect(check(deleteRg('compai-security'), 'fix', created)).toMatch(
      /only allowed in rollback/,
    );
    // Not created by this fix (for example, it already existed).
    expect(check(deleteRg('compai-security'), 'rollback')).toMatch(
      /fix created/,
    );
    expect(azureCreatedResource(step('PATCH', STORAGE, {}))).toBeNull();
  });

  it('refuses queryParams that repeat a URL query parameter', () => {
    const repeated: CloudApiStep = {
      ...step('GET', STORAGE),
      queryParams: { 'api-version': '2018-01-01' },
    };
    expect(check(repeated, 'read')).toMatch(/repeats the URL query/);
  });

  it('refuses allow rules from the internet in a fix, but allows deny rules', () => {
    const allowAll = step('PUT', NSG_RULE, {
      properties: {
        access: 'Allow',
        direction: 'Inbound',
        sourceAddressPrefix: 'Internet',
      },
    });
    expect(check(allowAll, 'fix')).toMatch(/large part of the internet/);
    for (const properties of [
      { access: 'Allow', sourceAddressPrefix: '0:0:0:0:0:0:0:0/0' },
      { access: 'Allow', sourceAddressPrefixes: ['0.0.0.0/1', '128.0.0.0/1'] },
    ]) {
      expect(check(step('PUT', NSG_RULE, { properties }), 'fix')).toMatch(
        /large part of the internet/,
      );
    }
    expect(
      check(
        step('PUT', NSG_RULE, {
          properties: {
            access: 'Deny',
            direction: 'Inbound',
            sourceAddressPrefix: '*',
          },
        }),
        'fix',
      ),
    ).toBeNull();
  });

  it('allows narrowing the source of an allow rule whose destination stays open', () => {
    const narrowed = (extra: Record<string, unknown>) =>
      step('PUT', NSG_RULE, {
        properties: {
          access: 'Allow',
          direction: 'Inbound',
          protocol: 'Tcp',
          sourceAddressPrefix: '10.0.0.0/16',
          destinationPortRange: '22',
          priority: 100,
          ...extra,
        },
      });
    expect(check(narrowed({ destinationAddressPrefix: '0.0.0.0/0' }), 'fix')).toBeNull();
    expect(check(narrowed({ destinationAddressPrefix: '*' }), 'fix')).toBeNull();
    expect(
      check(narrowed({ destinationAddressPrefixes: ['0.0.0.0/0'] }), 'fix'),
    ).toBeNull();
    for (const source of ['0.0.0.0/0', '*', 'Internet']) {
      expect(
        check(
          narrowed({ sourceAddressPrefix: source, destinationAddressPrefix: '*' }),
          'fix',
        ),
      ).toMatch(/large part of the internet/);
    }
  });

  it('refuses IP allowlist rules that open to the internet', () => {
    const cosmos = `${RG}/providers/Microsoft.DocumentDB/databaseAccounts/cosmos?api-version=2024-02-15-preview`;
    expect(
      check(
        step('PATCH', cosmos, {
          properties: { ipRules: [{ ipAddressOrRange: '0.0.0.0/0' }] },
        }),
        'fix',
      ),
    ).toMatch(/large part of the internet/);
    expect(
      check(
        step('PATCH', STORAGE, {
          properties: {
            networkAcls: { ipRules: [{ value: '0.0.0.0/1', action: 'Allow' }] },
          },
        }),
        'fix',
      ),
    ).toMatch(/large part of the internet/);
    expect(
      check(
        step('PATCH', STORAGE, {
          properties: {
            networkAcls: { ipRules: [{ value: '203.0.113.0/24', action: 'Allow' }] },
          },
        }),
        'fix',
      ),
    ).toBeNull();
  });

  it('refuses broad SQL firewall ranges in a fix', () => {
    const rule = (startIpAddress: string, endIpAddress: string) =>
      step(
        'PUT',
        `${RG}/providers/Microsoft.Sql/servers/db/firewallRules/office?api-version=2021-11-01`,
        { properties: { startIpAddress, endIpAddress } },
      );
    expect(check(rule('1.0.0.0', '255.255.255.255'), 'fix')).toMatch(
      /large part of the internet/,
    );
    expect(check(rule('0.0.0.0', '0.0.0.0'), 'fix')).toMatch(/Azure services/);
    expect(check(rule('203.0.113.10', '203.0.113.20'), 'fix')).toBeNull();
    // A malformed body is judged, not a crash.
    expect(
      check(step('PUT', NSG_RULE, { properties: 'Allow' }), 'fix'),
    ).toBeNull();
  });

  it('refuses disabling diagnostic log categories in a fix', () => {
    const diag = step(
      'PUT',
      `${STORAGE.split('?')[0]}/providers/Microsoft.Insights/diagnosticSettings/compai-diag?api-version=2021-05-01-preview`,
      { properties: { logs: [{ category: 'StorageRead', enabled: false }] } },
    );
    expect(check(diag, 'fix')).toMatch(/logs\.enabled/);
  });

  it('refuses weakening values in a fix', () => {
    const open = step('PATCH', STORAGE, {
      properties: { publicNetworkAccess: 'Enabled' },
    });
    expect(check(open, 'fix')).toMatch(/publicNetworkAccess/);
  });

  describe('rollback steps that reopen access or weaken a control', () => {
    const SQL = `${RG}/providers/Microsoft.Sql/servers/db`;
    const FIREWALL_RULE = `${SQL}/firewallRules/office?api-version=2021-11-01`;
    const AUDITING = `${SQL}/auditingSettings/default?api-version=2021-11-01`;
    const OTHER_STORAGE = `${RG}/providers/Microsoft.Storage/storageAccounts/payroll?api-version=2023-05-01`;
    const reopening: Array<[string, CloudApiStep]> = [
      [
        'storage public access and TLS 1.0',
        step('PATCH', STORAGE, {
          properties: {
            publicNetworkAccess: 'Enabled',
            allowBlobPublicAccess: true,
            minimumTlsVersion: 'TLS1_0',
          },
        }),
      ],
      [
        'an Internet-wide SQL firewall rule',
        step('PUT', FIREWALL_RULE, {
          properties: {
            startIpAddress: '0.0.0.0',
            endIpAddress: '255.255.255.255',
          },
        }),
      ],
      [
        'an NSG rule that allows any source',
        step('PUT', NSG_RULE, {
          properties: {
            access: 'Allow',
            direction: 'Inbound',
            sourceAddressPrefix: '*',
            destinationPortRange: '*',
            protocol: '*',
            priority: 100,
          },
        }),
      ],
      [
        'disabled SQL auditing',
        step('PUT', AUDITING, { properties: { state: 'Disabled' } }),
      ],
    ];
    /** The ARM read of the step's resource: its body plus read-only fields. */
    const readBack = (s: CloudApiStep) =>
      readOf(s.url, {
        id: new URL(s.url).pathname,
        name: 'resource',
        properties: {
          ...(s.body?.properties as object),
          provisioningState: 'Succeeded',
        },
      });

    it.each(reopening)(
      'refuses %s unless a read step observed it on the same resource',
      (_, s) => {
        expect(check(s, 'fix')).not.toBeNull();
        expect(check(s, 'rollback')).toMatch(/read step observed/);
        // The same values read from another resource do not count.
        expect(
          check(s, 'rollback', undefined, readOf(OTHER_STORAGE, s.body)),
        ).toMatch(/read step observed/);
        expect(check(s, 'rollback', undefined, readBack(s))).toBeNull();
      },
    );

    it('still allows rollback steps that open nothing without a read', () => {
      expect(
        check(
          step('PATCH', STORAGE, {
            properties: { allowBlobPublicAccess: false },
          }),
          'rollback',
        ),
      ).toBeNull();
    });
  });

  it('refuses access grants and identity changes in every phase', () => {
    const vault = step(
      'PATCH',
      `${RG}/providers/Microsoft.KeyVault/vaults/kv?api-version=2023-07-01`,
      {
        properties: {
          accessPolicies: [
            { objectId: 'attacker', permissions: { secrets: ['get'] } },
          ],
        },
      },
    );
    expect(check(vault, 'fix')).toMatch(/accessPolicies/);
    expect(check(vault, 'rollback')).toMatch(/accessPolicies/);
  });

  it('refuses references to other subscriptions in every phase', () => {
    const diag = step(
      'PUT',
      `${ARM}/providers/Microsoft.Insights/diagnosticSettings/compai-activity?api-version=2021-05-01-preview`,
      {
        properties: {
          workspaceId: `/subscriptions/${OTHER_SUB}/resourceGroups/x/providers/Microsoft.OperationalInsights/workspaces/exfil`,
        },
      },
    );
    expect(check(diag, 'fix')).toMatch(new RegExp(OTHER_SUB));
    expect(check(diag, 'rollback')).toMatch(new RegExp(OTHER_SUB));
  });

  it('only lets a fix write workspaces it names compai-*', () => {
    const workspace = (name: string) =>
      step(
        'PUT',
        `${RG}/providers/Microsoft.OperationalInsights/workspaces/${name}?api-version=2022-10-01`,
        { location: 'eastus', properties: { retentionInDays: 30 } },
      );
    expect(check(workspace('compai-security-logs-abcd'), 'fix')).toBeNull();
    expect(check(workspace('prod-logs'), 'fix')).toMatch(/compai-/);
  });
});
