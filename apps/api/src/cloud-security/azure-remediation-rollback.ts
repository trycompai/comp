import { Logger } from '@nestjs/common';
import { db, Prisma } from '@db';
import type { AzureApiStep } from './azure-ai-remediation.prompt';
import { executeAzurePlanSteps } from './azure-command-executor';
import { armTarget, type AzureScope } from './azure-command-policy';
import { logWriteAccess } from './azure-remediation-context';
import { describeStep, storedCreatedResources } from './cloud-remediation-plan';
import { storedObservedState } from './http-rollback-guard';
import { parseAzurePermissionError } from './remediation-error.utils';

const logger = new Logger('AzureRemediationService');

/**
 * Sends a recorded action's rollback steps. The stored steps are checked
 * against the remediation policy again, request by request, before anything
 * is sent.
 */
export async function rollbackAzureAction({
  action,
  appliedState,
  rollbackSteps,
  createdResourceUrls,
  accessToken,
  scope,
}: {
  action: {
    id: string;
    connectionId: string;
    remediationKey: string;
    checkResultId: string;
  };
  appliedState: Record<string, unknown> | null;
  rollbackSteps: AzureApiStep[];
  /** URLs of resources the fix created; see checkStoredHttpRollback(). */
  createdResourceUrls: readonly string[];
  accessToken: string;
  scope: AzureScope;
}) {
  for (const step of rollbackSteps) {
    logger.log(`Rollback step: ${describeStep(step)} — ${step.purpose}`);
  }
  let subscriptionId: string | undefined;
  try {
    subscriptionId = armTarget(new URL(rollbackSteps[0].url).pathname)
      ?.subscriptionId;
  } catch {
    subscriptionId = undefined;
  }
  if (subscriptionId) await logWriteAccess({ accessToken, subscriptionId });

  const result = await executeAzurePlanSteps({
    steps: rollbackSteps,
    accessToken,
    phase: 'rollback',
    scope,
    createdResources: storedCreatedResources(appliedState),
    deletableUrls: createdResourceUrls,
    observed: storedObservedState(appliedState),
  });

  if (result.error) {
    const permError = parseAzurePermissionError(result.error.message);
    logger.error(
      `Rollback failed at step ${result.error.stepIndex}: ${result.error.message}`,
    );
    await db.remediationAction.update({
      where: { id: action.id },
      data: {
        status: 'rollback_failed',
        rolledBackAt: new Date(),
        appliedState: {
          ...(appliedState ?? {}),
          rollbackError: result.error.message,
          rollbackCompletedSteps: result.results
            .filter((r) => r.success)
            .map((r) => ({
              method: r.step.method,
              url: r.step.url,
              purpose: r.step.purpose,
            })),
          rollbackFailedStep: {
            method: result.error.step.method,
            url: result.error.step.url,
            purpose: result.error.step.purpose,
            error: result.error.message,
          },
        } as unknown as Prisma.InputJsonValue,
      },
    });

    return {
      status: 'rollback_failed' as const,
      connectionId: action.connectionId,
      remediationKey: action.remediationKey,
      resourceId: action.checkResultId,
      error: result.error.message,
      ...(permError && {
        missingPermissions: permError.missingActions,
        permissionFixScript: permError.fixScript,
      }),
    };
  }

  await db.remediationAction.update({
    where: { id: action.id },
    data: { status: 'rolled_back', rolledBackAt: new Date() },
  });

  return {
    status: 'rolled_back' as const,
    connectionId: action.connectionId,
    remediationKey: action.remediationKey,
    resourceId: action.checkResultId,
  };
}
