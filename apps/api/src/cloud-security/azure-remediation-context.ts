import { Logger } from '@nestjs/common';
import { db } from '@db';
import { getManifest } from '@trycompai/integration-platform';
import type { CredentialVaultService } from '../integration-platform/services/credential-vault.service';
import type { OAuthCredentialsService } from '../integration-platform/services/oauth-credentials.service';
import type { FindingContext } from './ai-remediation.service';
import { executeAzurePlanSteps } from './azure-command-executor';
import type { AzureScope } from './azure-command-policy';
import type { ApprovedCloudPlan } from './cloud-remediation-plan';
import { observedState } from './cloud-request-body';
import type { AzureSecurityService } from './providers/azure-security.service';

/** Connection, finding, token, and scope lookups shared by Azure preview, execute, and rollback. */

const logger = new Logger('AzureRemediationService');

export interface AzureServices {
  credentialVaultService: CredentialVaultService;
  oauthCredentialsService: OAuthCredentialsService;
  azureSecurityService: AzureSecurityService;
}

/** Get a valid Azure access token, refreshing if expired. */
export async function getValidAzureToken(
  params: AzureServices & { connectionId: string; organizationId: string },
): Promise<string | null> {
  const { credentialVaultService, connectionId } = params;
  const manifest = getManifest('azure');
  const oauthConfig =
    manifest?.auth?.type === 'oauth2' ? manifest.auth.config : null;

  if (oauthConfig) {
    const oauthCreds = await params.oauthCredentialsService.getCredentials(
      'azure',
      params.organizationId,
    );
    if (oauthCreds) {
      const token = await credentialVaultService.getValidAccessToken(
        connectionId,
        {
          tokenUrl: oauthConfig.tokenUrl,
          refreshUrl: oauthConfig.refreshUrl,
          clientId: oauthCreds.clientId,
          clientSecret: oauthCreds.clientSecret,
          clientAuthMethod: oauthConfig.clientAuthMethod,
          scope: oauthCreds.scopes.join(' '),
          tokenParams: oauthConfig.tokenParams,
        },
      );
      if (token) return token;
    }
  }

  // Fallback: try raw credentials (legacy SP or expired token)
  const credentials =
    await credentialVaultService.getDecryptedCredentials(connectionId);
  if (!credentials) return null;
  if (credentials.access_token) return credentials.access_token as string;

  // Legacy service principal flow
  if (
    credentials.tenantId &&
    credentials.clientId &&
    credentials.clientSecret
  ) {
    return params.azureSecurityService.getAccessToken(
      credentials.tenantId as string,
      credentials.clientId as string,
      credentials.clientSecret as string,
    );
  }
  return null;
}

/**
 * The subscriptions explicitly configured on the connection: the picker's
 * `subscription_ids`, else the auto-detected `subscription_id`, else the
 * service-principal credential field.
 */
function readConfiguredSubscriptionIds({
  variables,
  credentials,
}: {
  variables: Record<string, unknown>;
  credentials: Record<string, unknown>;
}): string[] {
  const selected = variables.subscription_ids;
  if (Array.isArray(selected)) {
    const cleaned = selected
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (cleaned.length > 0) return [...new Set(cleaned)];
  }
  for (const legacy of [variables.subscription_id, credentials.subscriptionId]) {
    if (typeof legacy === 'string' && legacy.trim().length > 0) {
      return [legacy.trim()];
    }
  }
  return [];
}

/**
 * The subscriptions a remediation may touch: the connection's configured
 * subscriptions, else the first enabled one (what the scan would use).
 */
async function resolveAzureScope(
  params: AzureServices & {
    accessToken: string;
    variables: Record<string, unknown>;
    credentials: Record<string, unknown>;
  },
): Promise<AzureScope> {
  let ids = readConfiguredSubscriptionIds(params);
  if (ids.length === 0) {
    const detected = await params.azureSecurityService
      .detectSubscriptions(params.accessToken)
      .catch(() => []);
    ids = detected.slice(0, 1).map((s) => s.id);
  }
  if (ids.length === 0) {
    throw new Error(
      'No Azure subscription is configured for this connection. Run the Azure setup to select one.',
    );
  }
  return { subscriptionIds: new Set(ids.map((id) => id.toLowerCase())) };
}

/** The active Azure connection, the finding, a valid token, and the subscription scope. */
export async function loadAzureContext(
  params: AzureServices & {
    connectionId: string;
    organizationId: string;
    checkResultId: string;
  },
) {
  const { connectionId, organizationId, checkResultId } = params;
  const connection = await db.integrationConnection.findFirst({
    where: { id: connectionId, organizationId, status: 'active' },
    include: { provider: true },
  });
  if (!connection || connection.provider.slug !== 'azure') {
    throw new Error('Azure connection not found or not active');
  }

  const accessToken = await getValidAzureToken(params);
  if (!accessToken) {
    throw new Error(
      'Azure access token unavailable. Please reconnect the integration.',
    );
  }

  const checkResult = await db.integrationCheckResult.findFirst({
    where: { id: checkResultId, checkRun: { connectionId } },
  });
  if (!checkResult) {
    throw new Error(`Check result ${checkResultId} not found`);
  }

  const evidence = (checkResult.evidence ?? {}) as Record<string, unknown>;
  const finding: FindingContext = {
    title: checkResult.title ?? '',
    description: checkResult.description,
    severity: checkResult.severity,
    resourceType: checkResult.resourceType ?? 'azure-resource',
    resourceId: checkResult.resourceId ?? '',
    remediation: checkResult.remediation,
    findingKey: (evidence.findingKey as string) ?? '',
    evidence,
  };

  const credentials =
    (await params.credentialVaultService.getDecryptedCredentials(
      connectionId,
    )) ?? {};
  const scope = await resolveAzureScope({
    ...params,
    accessToken,
    variables: (connection.variables ?? {}) as Record<string, unknown>,
    credentials,
  });

  return { finding, accessToken, scope };
}

const AZURE_SUBSCRIPTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Pre-flight: logs whether the token has write access on the subscription,
 * so a failing fix has a clear cause in the logs. Never changes access.
 */
export async function logWriteAccess(params: {
  accessToken: string;
  subscriptionId: string;
}): Promise<void> {
  if (!AZURE_SUBSCRIPTION_ID.test(params.subscriptionId)) {
    logger.warn('Skipping permission pre-flight: invalid subscription id');
    return;
  }
  try {
    const resp = await fetch(
      `https://management.azure.com/subscriptions/${encodeURIComponent(params.subscriptionId)}/providers/Microsoft.Authorization/permissions?api-version=2022-04-01`,
      { headers: { Authorization: `Bearer ${params.accessToken}` } },
    );
    if (!resp.ok) {
      logger.warn('Could not check permissions — proceeding anyway');
      return;
    }
    const data = (await resp.json()) as {
      value?: Array<{ actions: string[] }>;
    };
    const hasWrite = (data.value ?? [])
      .flatMap((p) => p.actions)
      .some((a) => a === '*' || a === '*/write' || a.endsWith('/write'));
    if (hasWrite) logger.log('Pre-flight: write access confirmed');
    else
      logger.warn(
        'Pre-flight: no write access detected — fix may fail. Assign Contributor role to the app registration.',
      );
  } catch (err) {
    logger.warn(
      `Pre-flight permission check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * The approved reads' responses by purpose, and by resource (`observed`, what
 * a rollback may restore); `complete` when every read succeeded.
 */
export async function readState(params: {
  plan: ApprovedCloudPlan;
  accessToken: string;
  scope: AzureScope;
}): Promise<{
  state: Record<string, unknown>;
  observed: Map<string, unknown>;
  complete: boolean;
}> {
  const state: Record<string, unknown> = {};
  if (params.plan.readSteps.length === 0) {
    return { state, observed: new Map(), complete: true };
  }
  const readResult = await executeAzurePlanSteps({
    steps: params.plan.readSteps,
    accessToken: params.accessToken,
    phase: 'read',
    scope: params.scope,
  });
  for (const r of readResult.results) {
    if (r.success && r.response) state[r.step.purpose] = r.response;
  }
  const observed = observedState(
    readResult.results.map((r) => ({ url: r.step.url, response: r.response })),
  );
  const complete =
    !readResult.error &&
    readResult.results.length === params.plan.readSteps.length;
  return { state, observed, complete };
}
