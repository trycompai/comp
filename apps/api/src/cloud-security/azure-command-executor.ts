import { Logger } from '@nestjs/common';
import type { AzureApiStep } from './azure-ai-remediation.prompt';
import {
  type AzureScope,
  azureCreatedResource,
  checkAzureStepPolicy,
} from './azure-command-policy';
import { ARM_HOST } from './azure-command-allowlist';
import { ARM_ORIGIN } from './providers/azure/azure-arm-url';
import type { StepPhase } from './cloud-remediation-plan';
import { type ObservedState, rollbackTargetsFix } from './cloud-request-body';
import {
  azureCreatedResourceUrls,
  firstRefusedStep,
  isDeleteAllowed,
} from './http-rollback-guard';

const logger = new Logger('AzureCommandExecutor');

const MAX_STEP_RETRIES = 3;
const MAX_POLL_MS = 120_000;

export interface AzureStepResult {
  step: AzureApiStep;
  success: boolean;
  statusCode?: number;
  response?: unknown;
  error?: string;
  /** True when a read right before the PUT found no resource, so this step created it. */
  created?: boolean;
}

export interface AzureExecutionResult {
  results: AzureStepResult[];
  /** Resources this run created, as resourceKey(). */
  createdResources: string[];
  error?: {
    stepIndex: number;
    step: AzureApiStep;
    message: string;
  };
}

/**
 * Execute Azure ARM API steps sequentially with self-healing:
 * - Retries on throttling (429) and server errors (5xx)
 * - Waits for resources still provisioning
 * - Auto-rolls back on partial failure
 *
 * Every request is checked against the remediation policy for `phase` and the
 * connection's subscriptions (`scope`) right before it is sent; a refused
 * request is never sent. Nothing outside the steps is sent except reads:
 * resource providers are not registered. A rollback may only delete
 * resources in `createdResources` or created by this run, may only reopen
 * access by restoring what the read steps saw (`observed`), and is refused
 * as a whole, before anything is sent, if any step is refused. Automatic
 * rollback step r only runs when it targets the resource of fix step r.
 *
 * In addition, DELETE runs only against `deletableUrls`: resources this
 * remediation's own fix steps newly created (PUT answered 201, or the
 * resource was missing right before a PUT that succeeded).
 */
export async function executeAzurePlanSteps(params: {
  steps: AzureApiStep[];
  accessToken: string;
  phase: StepPhase;
  scope: AzureScope;
  autoRollbackSteps?: AzureApiStep[];
  createdResources?: string[];
  deletableUrls?: readonly string[];
  observed?: ObservedState;
}): Promise<AzureExecutionResult> {
  const { steps, accessToken, autoRollbackSteps, phase, scope } = params;
  const { deletableUrls, observed } = params;
  const created = new Set(params.createdResources);

  // Validate ALL step URLs before executing any — prevents SSRF on read/fix/rollback steps
  const allSteps = [...steps, ...(autoRollbackSteps ?? [])];
  const validationErrors = validateAzurePlanSteps(allSteps);
  if (validationErrors.length > 0) {
    return {
      results: [],
      createdResources: [],
      error: {
        stepIndex: 0,
        step: steps[0] ?? allSteps[0],
        message: `URL validation failed: ${validationErrors.join('; ')}`,
      },
    };
  }

  const results: AzureStepResult[] = [];

  const refusedRollback =
    phase === 'rollback' &&
    (await firstRefusedStep(steps, (step) =>
      checkAzureStepPolicy({ step, phase, scope, created, observed }),
    ));
  if (refusedRollback) {
    return { results: [], createdResources: [], error: refusedRollback };
  }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const violation = checkAzureStepPolicy({
      step,
      phase,
      scope,
      created,
      observed,
    });
    const createdKey =
      !violation && phase === 'fix' ? azureCreatedResource(step) : null;
    const isNew =
      createdKey !== null &&
      (await resourceIsMissing({ step, accessToken, scope }));
    const result: AzureStepResult = violation
      ? {
          step,
          success: false,
          error: `Refused by the remediation policy: ${violation}`,
        }
      : await executeWithRetry(step, accessToken, deletableUrls);
    results.push(result);
    if (result.success && result.statusCode !== 409 && isNew && createdKey) {
      created.add(createdKey);
      result.created = true;
    }

    if (!result.success) {
      // Auto-rollback completed steps
      if (autoRollbackSteps && i > 0) {
        const createdUrls = azureCreatedResourceUrls(results);
        logger.warn(
          `Step ${i} failed, auto-rolling back ${Math.min(i, autoRollbackSteps.length)} steps`,
        );
        for (let r = Math.min(i, autoRollbackSteps.length) - 1; r >= 0; r--) {
          const rollbackStep = autoRollbackSteps[r];
          if (!rollbackStep) continue;
          const refused = rollbackTargetsFix({
            rollback: rollbackStep,
            fix: steps[r],
            created: azureCreatedResource(steps[r]),
          })
            ? checkAzureStepPolicy({
                step: rollbackStep,
                phase: 'rollback',
                scope,
                created,
                observed,
              })
            : 'does not target the resource of its fix step';
          if (refused) {
            logger.warn(`Rollback step ${r} refused: ${refused}`);
            continue;
          }
          try {
            await executeWithRetry(rollbackStep, accessToken, createdUrls);
            logger.log(`Rollback step ${r} succeeded`);
          } catch (err) {
            logger.warn(
              `Rollback step ${r} failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }

      return {
        results,
        createdResources: [...created],
        error: {
          stepIndex: i,
          step,
          message:
            result.error || `Step ${i} failed with status ${result.statusCode}`,
        },
      };
    }
  }

  return { results, createdResources: [...created] };
}

/**
 * Whether the resource a PUT targets does not exist yet (GET returns 404), so
 * the PUT creates it. Any other answer counts as existing: a rollback must
 * never delete a resource the fix did not create.
 */
async function resourceIsMissing(params: {
  step: AzureApiStep;
  accessToken: string;
  scope: AzureScope;
}): Promise<boolean> {
  const read: AzureApiStep = {
    method: 'GET',
    url: params.step.url,
    queryParams: params.step.queryParams,
    purpose: 'Check whether the resource exists',
  };
  if (
    checkAzureStepPolicy({ step: read, phase: 'read', scope: params.scope })
  ) {
    return false;
  }
  const result = await executeOnce(read, params.accessToken);
  return result.statusCode === 404;
}

/**
 * Execute a single API call with up to MAX_STEP_RETRIES attempts.
 * Each retry auto-heals the specific error before retrying.
 */
async function executeWithRetry(
  step: AzureApiStep,
  accessToken: string,
  deletableUrls?: readonly string[],
): Promise<AzureStepResult> {
  // Safety: DELETE only resources this remediation created
  if (step.method === 'DELETE' && !isDeleteAllowed(step, deletableUrls)) {
    return {
      step,
      success: false,
      error:
        'DELETE is blocked: only resources this remediation created can be deleted.',
    };
  }

  for (let attempt = 0; attempt < MAX_STEP_RETRIES; attempt++) {
    const result = await executeOnce(step, accessToken);

    if (result.success) return result;

    const err = result.error ?? '';
    const code = result.statusCode ?? 0;
    const canRetry = attempt < MAX_STEP_RETRIES - 1;

    // --- Self-healing by error type ---

    // 429 Throttled → wait and retry
    if (code === 429 && canRetry) {
      const delay = 3000 * (attempt + 1);
      logger.warn(
        `Throttled (429), waiting ${delay}ms before retry ${attempt + 1}`,
      );
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }

    // 5xx Server error → wait and retry
    if (code >= 500 && canRetry) {
      logger.warn(`Server error (${code}), retrying in 2s...`);
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }

    // 409 Resource provisioning → wait and retry
    if (
      code === 409 &&
      (err.includes('provisioning state') ||
        err.includes('Creating') ||
        err.includes('Updating')) &&
      canRetry
    ) {
      logger.warn('Resource still provisioning, waiting 10s...');
      await new Promise((r) => setTimeout(r, 10_000));
      continue;
    }

    // 409 Conflict "already exists" on write → treat as success
    if (
      code === 409 &&
      step.method !== 'GET' &&
      (err.includes('already exists') || err.includes('AlreadyExists'))
    ) {
      return {
        step,
        success: true,
        statusCode: 409,
        response: { note: 'Already exists' },
      };
    }

    // 409 Soft-deleted → can't auto-heal, return clear error
    if (
      code === 409 &&
      (err.includes('soft-delete') || err.includes('SoftDeleted'))
    ) {
      return {
        step,
        success: false,
        statusCode: 409,
        error: `Name blocked by soft-deleted resource. ${err.slice(0, 200)}`,
      };
    }

    // 404 on GET → valid (resource doesn't exist)
    if (code === 404 && step.method === 'GET') {
      return { step, success: true, statusCode: 404, response: null };
    }

    // 401 → token expired (but NOT if it's a provider registration issue)
    if (code === 401 && !err.includes('register the subscription')) {
      return {
        step,
        success: false,
        statusCode: 401,
        error: 'Access token expired. Reconnect the integration.',
      };
    }

    // 403 → permission denied, return for higher-level self-healing
    if (code === 403) {
      return result;
    }

    // 400 Bad Request → can't self-heal at this level
    if (code === 400) {
      return result;
    }

    // Unknown error on last attempt → return as-is
    return result;
  }

  return { step, success: false, error: 'Max retries exceeded' };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The URL to send for a checked ARM step. The host is fixed, and each path
 * segment and query part is encoded again, so the step sets only the path
 * and the query.
 */
export function armRequestUrl(url: URL): string {
  const path = url.pathname
    .split('/')
    .map((segment) => encodeURIComponent(decodeSegment(segment)))
    .join('/');
  const query = [...url.searchParams]
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
    )
    .join('&');
  return `https://management.azure.com${path}${query ? `?${query}` : ''}`;
}

/** Execute a single HTTP call and return the result. */
async function executeOnce(
  step: AzureApiStep,
  accessToken: string,
): Promise<AzureStepResult> {
  const url = new URL(step.url);
  if (url.origin !== ARM_ORIGIN) {
    return {
      step,
      success: false,
      error: `Only ${ARM_ORIGIN} requests are allowed`,
    };
  }
  if (step.queryParams) {
    for (const [key, value] of Object.entries(step.queryParams)) {
      url.searchParams.set(key, value);
    }
  }

  logger.log(`${step.method} ${url.pathname} — ${step.purpose}`);

  let response: Response;
  try {
    response = await fetch(armRequestUrl(url), {
      method: step.method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: step.body ? JSON.stringify(step.body) : undefined,
    });
  } catch (err) {
    return {
      step,
      success: false,
      error: `Network error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // 202 Accepted → poll async operation
  if (response.status === 202) {
    const pollUrl =
      response.headers.get('Azure-AsyncOperation') ||
      response.headers.get('Location');
    if (pollUrl) {
      const pollRefused = asyncPollUrlProblem(pollUrl);
      if (pollRefused) return { step, success: false, error: pollRefused };
      try {
        const finalResult = await pollAsyncOperation(pollUrl, accessToken);
        if (finalResult === null) {
          return {
            step,
            success: false,
            error: 'Async operation timed out or failed to poll',
          };
        }
        return { step, success: true, statusCode: 200, response: finalResult };
      } catch (pollErr) {
        return {
          step,
          success: false,
          error: `Async operation failed: ${pollErr instanceof Error ? pollErr.message : String(pollErr)}`,
        };
      }
    }
    return { step, success: true, statusCode: 202, response: null };
  }

  // 204 No Content
  if (response.status === 204) {
    return { step, success: true, statusCode: 204, response: null };
  }

  // Success
  if (response.ok) {
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { rawBody: text };
      }
    }
    return { step, success: true, statusCode: response.status, response: data };
  }

  // Error — read body for diagnostics
  const errorText = await response.text();
  if (response.status === 409) {
    logger.warn(
      `409 for ${step.method} ${url.pathname}: ${errorText.slice(0, 300)}`,
    );
  }

  return {
    step,
    success: false,
    statusCode: response.status,
    error: errorText,
  };
}

// ─── Async Operation Polling ───────────────────────────────────────────────

async function pollAsyncOperation(
  pollUrl: string,
  accessToken: string,
): Promise<unknown> {
  const startTime = Date.now();
  let interval = 2000;

  while (Date.now() - startTime < MAX_POLL_MS) {
    await new Promise((r) => setTimeout(r, interval));
    interval = Math.min(interval * 1.5, 10_000);

    const resp = await fetch(pollUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
    });

    if (!resp.ok) {
      logger.warn(`Async poll failed: ${resp.status}`);
      return null;
    }

    const data = (await resp.json()) as Record<string, unknown>;
    const status = (data.status as string)?.toLowerCase();

    if (status === 'succeeded' || status === 'completed') {
      return data;
    }
    if (
      status === 'failed' ||
      status === 'canceled' ||
      status === 'cancelled'
    ) {
      const error = data.error as Record<string, unknown> | undefined;
      throw new Error(
        `Async operation ${status}: ${(error?.message as string) ?? 'unknown'}`,
      );
    }
  }

  logger.warn(`Async operation timed out after ${MAX_POLL_MS}ms`);
  return null;
}

/**
 * Why an Azure-AsyncOperation / Location header may not be polled, or null.
 * The header comes from the response and gets the customer's token, so it
 * may only point at the ARM host over HTTPS.
 */
export function asyncPollUrlProblem(pollUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(pollUrl);
  } catch {
    return 'Async poll URL is malformed';
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== ARM_HOST ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return `Async poll URL must be https://${ARM_HOST}, got ${parsed.protocol}//${parsed.host}`;
  }
  return null;
}

/**
 * Validate Azure API steps for safety.
 */
const AZURE_ALLOWED_HOSTS = new Set([
  'management.azure.com',
  'graph.microsoft.com',
]);

export function validateAzurePlanSteps(steps: AzureApiStep[]): string[] {
  const errors: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step.url) {
      errors.push(`Step ${i}: URL is required`);
      continue;
    }
    if (!step.method) errors.push(`Step ${i}: method is required`);
    try {
      const parsed = new URL(step.url);
      if (parsed.protocol !== 'https:') {
        errors.push(`Step ${i}: URL must use HTTPS`);
      }
      if (!AZURE_ALLOWED_HOSTS.has(parsed.hostname)) {
        errors.push(`Step ${i}: URL must target Azure Management or Graph API`);
      }
    } catch {
      errors.push(`Step ${i}: URL must be a valid absolute URL`);
    }
    if (
      step.method === 'DELETE' &&
      step.url?.match(/\/subscriptions\/[^/]+$/)
    ) {
      errors.push(`Step ${i}: Cannot delete a subscription`);
    }
    if (
      step.method !== 'GET' &&
      step.url?.includes('/providers/Microsoft.Authorization/roleDefinitions/')
    ) {
      errors.push(`Step ${i}: Cannot modify built-in role definitions`);
    }
  }
  return errors;
}
