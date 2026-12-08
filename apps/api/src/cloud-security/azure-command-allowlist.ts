import type { CloudApiStep } from './cloud-remediation-plan';
import type { WeakeningRule } from './cloud-request-body';

/**
 * Allowlists for AI-generated Azure remediation requests. See
 * azure-command-policy.ts for how they are enforced.
 */

export const ARM_HOST = 'management.azure.com';

/** Resource types a fix step may change, by lowercase type, with the methods allowed. */
export const FIX_OPERATIONS: Record<string, readonly CloudApiStep['method'][]> =
  {
    'microsoft.keyvault/vaults': ['PATCH'],
    'microsoft.network/networksecuritygroups/securityrules': ['PUT'],
    'microsoft.network/networkwatchers/flowlogs': ['PUT'],
    'microsoft.storage/storageaccounts': ['PATCH'],
    'microsoft.storage/storageaccounts/blobservices': ['PUT', 'PATCH'],
    'microsoft.storage/storageaccounts/fileservices': ['PUT', 'PATCH'],
    'microsoft.sql/servers': ['PATCH'],
    'microsoft.sql/servers/auditingsettings': ['PUT', 'PATCH'],
    'microsoft.sql/servers/securityalertpolicies': ['PUT', 'PATCH'],
    'microsoft.sql/servers/firewallrules': ['PUT'],
    'microsoft.sql/servers/databases/transparentdataencryption': [
      'PUT',
      'PATCH',
    ],
    'microsoft.sql/servers/databases/auditingsettings': ['PUT', 'PATCH'],
    'microsoft.dbforpostgresql/servers': ['PATCH'],
    'microsoft.dbformysql/servers': ['PATCH'],
    'microsoft.dbforpostgresql/flexibleservers/configurations': ['PUT'],
    'microsoft.dbformysql/flexibleservers/configurations': ['PUT'],
    'microsoft.insights/diagnosticsettings': ['PUT'],
    'microsoft.insights/activitylogalerts': ['PUT'],
    'microsoft.operationalinsights/workspaces': ['PUT'],
    resourcegroups: ['PUT'],
    'microsoft.containerservice/managedclusters': ['PATCH'],
    'microsoft.containerregistry/registries': ['PATCH'],
    'microsoft.documentdb/databaseaccounts': ['PATCH'],
    'microsoft.web/sites': ['PATCH'],
    'microsoft.web/sites/config': ['PUT', 'PATCH'],
    'microsoft.cache/redis': ['PATCH'],
  };

/** Types whose PUT would overwrite an existing container: only compai-* names may be written. */
export const COMPAI_ONLY_WRITES = new Set([
  'microsoft.operationalinsights/workspaces',
  'resourcegroups',
]);

/** Types a rollback step may DELETE — only resources a fix created (named compai-*). */
export const ROLLBACK_DELETES = new Set([
  'microsoft.insights/diagnosticsettings',
  'microsoft.insights/activitylogalerts',
  'microsoft.operationalinsights/workspaces',
  'microsoft.network/networksecuritygroups/securityrules',
  'microsoft.network/networkwatchers/flowlogs',
  'microsoft.sql/servers/firewallrules',
  'resourcegroups',
]);

/** Reads that return secrets or data rather than configuration. */
export const SENSITIVE_READ =
  /\/(listkeys|listsecrets|listcredentials|listconnectionstrings)|microsoft\.keyvault\/vaults\/[^/]+\/secrets|microsoft\.automation\/automationaccounts\/[^/]+\/(variables|credentials)/i;

/** Credentials, code, identity, and access-grant settings: a security fix never needs to set them. */
export const FORBIDDEN_KEYS = new Set(
  [
    'accessPolicies',
    'identity',
    'administratorLogin',
    'administratorLoginPassword',
    'adminPassword',
    'password',
    'tenantId',
    'principalId',
    'roleDefinitionId',
    'servicePrincipalProfile',
    'aadProfile',
    'identityProfile',
    'linuxProfile',
    'windowsProfile',
    'appSettings',
    'connectionStrings',
    'linuxFxVersion',
    'windowsFxVersion',
    'appCommandLine',
    'scmType',
    'customData',
    'userData',
    'keyVaultReferenceIdentity',
    'azureADOnlyAuthentication',
    'administrators',
    'publishingUsername',
  ].map((key) => key.toLowerCase()),
);

export const OPEN_SOURCES = new Set(['*', 'internet', 'any']);

/** Values a fix step may not set: they open access or weaken a control. */
export const WEAKENING: readonly WeakeningRule[] = [
  [['publicNetworkAccess'], ['Enabled']],
  [['allowBlobPublicAccess'], [true]],
  [['allowSharedKeyAccess'], [true]],
  [['defaultAction'], ['Allow']],
  [['supportsHttpsTrafficOnly'], [false]],
  [['httpsOnly'], [false]],
  [['minimumTlsVersion'], ['TLS1_0', 'TLS1_1', '1.0', '1.1']],
  [['minimalTlsVersion'], ['1.0', '1.1']],
  [['minTlsVersion'], ['1.0', '1.1']],
  [['enableSoftDelete'], [false]],
  [['adminUserEnabled'], [true]],
  [['disableLocalAuth'], [false]],
  [['enableNonSslPort'], [true]],
  [['ftpsState'], ['AllAllowed']],
  [['state'], ['Disabled']],
  [['logs', 'enabled'], [false]],
  [['metrics', 'enabled'], [false]],
];

export const ARM_ID_SUBSCRIPTION = /\/subscriptions\/([^/\s"]+)/gi;
