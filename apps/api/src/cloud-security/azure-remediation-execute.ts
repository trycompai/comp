import { Logger } from '@nestjs/common';
import { db, Prisma } from '@db';
import type { FindingContext } from './ai-remediation.service';
import { executeAzurePlanSteps } from './azure-command-executor';
import {
  armTarget,
  type AzureScope,
  checkAzureStepPolicy,
} from './azure-command-policy';
import { logWriteAccess, readState } from './azure-remediation-context';
import { type ApprovedCloudPlan, describeStep } from './cloud-remediation-plan';
import { hashApprovedPlan } from './remediation-plan-approval';
import {
  azureCreatedResourceUrls,
  azureStepChangedState,
  guardHttpRollbackSteps,
} from './http-rollback-guard';
import { parseAzurePermissionError } from './remediation-error.utils';

const logger = new Logger('AzureRemediationService');

/**
 * Runs an approved Azure plan for a recorded remediation action: approved
 * read steps, then fix steps (with automatic rollback on partial failure),
 * then verification. The plan runs unchanged; every request is checked
 * against the remediation policy right before it is sent.
 */
export async function executeApprovedAzurePlan({
  actionId,
  plan,
  finding,
  accessToken,
  scope,
}: {
  actionId: string;
  plan: ApprovedCloudPlan;
  finding: FindingContext;
  accessToken: string;
  scope: AzureScope;
}) {
  const planHash = hashApprovedPlan(plan);
  try {
    const before = await readState({ plan, accessToken, scope });
    const previousState = before.state;

    const subscriptionId = armTarget(
      new URL(plan.fixSteps[0].url).pathname,
    )?.subscriptionId;
    if (subscriptionId) await logWriteAccess({ accessToken, subscriptionId });

    for (const step of plan.fixSteps) {
      logger.log(`Fix step: ${describeStep(step)} — ${step.purpose}`);
    }
    const fixResult = await executeAzurePlanSteps({
      steps: plan.fixSteps,
      accessToken,
      phase: 'fix',
      scope,
      autoRollbackSteps: plan.rollbackSteps,
      observed: before.observed,
    });
    for (const r of fixResult.results) {
      logger.log(
        `Step result: ${describeStep(r.step)} → ${r.success ? `${r.statusCode} OK` : `FAILED: ${r.error}`}`,
      );
    }

    if (fixResult.error) {
      const permError = parseAzurePermissionError(fixResult.error.message);
      await db.remediationAction.update({
        where: { id: actionId },
        data: {
          status: 'failed',
          previousState: previousState as unknown as Prisma.InputJsonValue,
          appliedState: {
            planHash,
            error: fixResult.error.message,
            stepIndex: fixResult.error.stepIndex,
            completedSteps: fixResult.results
              .filter((r) => r.success)
              .map((r) => ({
                method: r.step.method,
                url: r.step.url,
                purpose: r.step.purpose,
                statusCode: r.statusCode,
              })),
            failedStep: {
              method: fixResult.error.step.method,
              url: fixResult.error.step.url,
              purpose: fixResult.error.step.purpose,
              error: fixResult.error.message,
            },
            rollbackSteps: plan.rollbackSteps,
            ...(permError && {
              missingActions: permError.missingActions,
              fixScript: permError.fixScript,
            }),
          } as unknown as Prisma.InputJsonValue,
          executedAt: new Date(),
        },
      });

      return {
        actionId,
        status: 'failed' as const,
        resourceId: finding.resourceId,
        error: fixResult.error.message,
        previousState,
        ...(permError && {
          missingPermissions: permError.missingActions,
          permissionFixScript: permError.fixScript,
        }),
      };
    }

    // Verify — re-read the resource to confirm the fix took effect. A
    // failed read is not proof of a change, so every read must succeed.
    let verified = false;
    if (plan.readSteps.length > 0 && before.complete) {
      await new Promise((r) => setTimeout(r, 2000));
      const after = await readState({ plan, accessToken, scope });
      verified =
        after.complete &&
        JSON.stringify(after.state) !== JSON.stringify(previousState);
    }

    // Store only a rollback that may run: no DELETE of anything this fix did
    // not create, no reopening beyond what it observed (stored with it).
    const createdResourceUrls = azureCreatedResourceUrls(fixResult.results);
    const rollback = guardHttpRollbackSteps({
      rollbackSteps: plan.rollbackSteps,
      createdResourceUrls,
      changedState: fixResult.results.some(azureStepChangedState),
      policy: (step) =>
        checkAzureStepPolicy({
          step,
          phase: 'rollback',
          scope,
          created: new Set(fixResult.createdResources),
          observed: before.observed,
        }),
    });
    if (rollback.refused.length > 0) {
      logger.warn(`Dropped rollback steps: ${rollback.refused.join('; ')}`);
    }

    const status: 'success' | 'unverified' = verified
      ? 'success'
      : 'unverified';
    await db.remediationAction.update({
      where: { id: actionId },
      data: {
        status,
        previousState: previousState as unknown as Prisma.InputJsonValue,
        appliedState: {
          planHash,
          steps: fixResult.results.map((r) => ({
            purpose: r.step.purpose,
            statusCode: r.statusCode,
            response: r.response,
          })),
          rollbackSteps: rollback.steps,
          // A manual rollback may only delete resources this run created.
          createdResources: fixResult.createdResources,
          createdResourceUrls,
          observedState: Object.fromEntries(before.observed),
          verified,
        } as unknown as Prisma.InputJsonValue,
        executedAt: new Date(),
      },
    });

    if (!verified) {
      logger.warn(
        `Fix for ${finding.findingKey} executed but verification shows no state change.`,
      );
    }

    return {
      actionId,
      status,
      resourceId: finding.resourceId,
      previousState,
      appliedState: { description: plan.description, verified },
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    await db.remediationAction.update({
      where: { id: actionId },
      data: {
        status: 'failed',
        appliedState: { planHash, error: msg },
        executedAt: new Date(),
      },
    });
    throw error;
  }
}
