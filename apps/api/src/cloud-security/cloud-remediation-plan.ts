import type { AzureApiStep } from './azure-ai-remediation.prompt';
import { rollbackTargetsFix } from './cloud-request-body';
import {
  hashApprovedPlan,
  MAX_APPROVAL_TOKEN_LENGTH,
  signPlanApproval,
} from './remediation-plan-approval';

/**
 * Builds the exact plan a user approves for an Azure remediation. All policy
 * checks happen here, during the preview, so execution can run the approved
 * requests unchanged. The executor checks every request again before it is
 * sent.
 */

export type StepPhase = 'read' | 'fix' | 'rollback';

export type CloudApiStep = AzureApiStep;

/** The plan a user approves; execute runs it unchanged. */
export interface ApprovedCloudPlan {
  description: string;
  risk: 'low' | 'medium' | 'high' | 'critical';
  rollbackSupported: boolean;
  readSteps: CloudApiStep[];
  fixSteps: CloudApiStep[];
  rollbackSteps: CloudApiStep[];
}

/**
 * Azure requests carry their own regions in their URLs; the approval binds
 * the connection's subscriptions instead (accountId).
 */
export const CLOUD_PLAN_REGION = 'global';

/** The connection's Azure subscriptions, as one approval accountId. */
export function scopeAccountId(ids: Iterable<string>): string {
  return [...ids].sort().join(',');
}

/** Returns why a step may not run in `phase`, or null when it may. */
export type CheckCloudStep = (args: {
  step: CloudApiStep;
  phase: StepPhase;
  /** The plan's fix steps, so a rollback step can be judged against their result. */
  fixSteps: CloudApiStep[];
}) => Promise<string | null>;

type ValidateSteps = (steps: CloudApiStep[]) => string[];

type Prepared<T> = { ok: true; value: T } | { ok: false; problems: string[] };

interface PlanInput {
  description: string;
  risk: ApprovedCloudPlan['risk'];
  rollbackSupported: boolean;
  currentState: Record<string, unknown>;
  proposedState: Record<string, unknown>;
  fixSteps: CloudApiStep[];
  rollbackSteps: CloudApiStep[];
  guidedSteps?: string[];
  reason?: string;
}

/** "METHOD host/path" — what a step does, for logs, errors, and the preview. */
export function describeStep(step: Pick<CloudApiStep, 'method' | 'url'>) {
  try {
    const url = new URL(step.url);
    return `${step.method} ${url.host}${url.pathname}`;
  } catch {
    return `${step.method} ${step.url}`;
  }
}

/** The resources `fixSteps` may create: what a previewed rollback may delete. */
export function createdBy(
  fixSteps: CloudApiStep[],
  createdResource: (step: CloudApiStep) => string | null,
): Set<string> {
  return new Set(fixSteps.flatMap((step) => createdResource(step) ?? []));
}

/** The resources a recorded fix created, from its applied state. */
export function storedCreatedResources(
  appliedState: Record<string, unknown> | null,
): string[] {
  const stored = appliedState?.createdResources;
  return Array.isArray(stored)
    ? stored.filter((key): key is string => typeof key === 'string')
    : [];
}

/**
 * Whether rollback step `index` undoes its fix step: it targets the resource
 * that fixSteps[index] changes or creates. Steps past the last fix step must
 * target a resource some fix step changes or creates.
 */
function undoesFixStep(params: {
  index: number;
  step: CloudApiStep;
  fixSteps: CloudApiStep[];
  createdResource: (step: CloudApiStep) => string | null;
}): boolean {
  const { index, step, fixSteps, createdResource } = params;
  const candidates = index < fixSteps.length ? [fixSteps[index]] : fixSteps;
  return candidates.some((fix) =>
    rollbackTargetsFix({ rollback: step, fix, created: createdResource(fix) }),
  );
}

/**
 * Read steps that may run before the user approves anything. Steps that are
 * invalid or not read-only are dropped (and reported) rather than run.
 */
export async function prepareReadSteps(params: {
  steps: CloudApiStep[];
  check: CheckCloudStep;
  validate: ValidateSteps;
}): Promise<{ steps: CloudApiStep[]; dropped: string[] }> {
  const steps: CloudApiStep[] = [];
  const dropped: string[] = [];
  for (const step of params.steps) {
    const problem =
      params.validate([step])[0] ??
      (await params.check({ step, phase: 'read', fixSteps: [] }));
    if (problem) dropped.push(`${describeStep(step)}: ${problem}`);
    else steps.push(step);
  }
  return { steps, dropped };
}

/**
 * The plan to show and sign, or why it cannot be offered. Any fix step that
 * fails validation or the policy refuses the whole plan. Automatic rollback
 * pairs rollbackSteps[i] with fixSteps[i], so a rollback step that is refused
 * or targets another resource drops the whole rollback rather than shifting
 * the pairing. `createdResource` is the resource a fix step creates, if any.
 */
export async function prepareApprovedPlan(params: {
  plan: PlanInput;
  readSteps: CloudApiStep[];
  check: CheckCloudStep;
  validate: ValidateSteps;
  createdResource: (step: CloudApiStep) => string | null;
}): Promise<Prepared<ApprovedCloudPlan>> {
  const { plan, readSteps, check, validate, createdResource } = params;
  const fixSteps = plan.fixSteps ?? [];
  if (fixSteps.length === 0) {
    return { ok: false, problems: ['The plan has no executable fix steps.'] };
  }

  const problems = validate(fixSteps);
  for (const [index, step] of fixSteps.entries()) {
    const problem = await check({ step, phase: 'fix', fixSteps });
    if (problem) {
      problems.push(
        `fix step ${index + 1} (${describeStep(step)}): ${problem}`,
      );
    }
  }
  if (problems.length > 0) return { ok: false, problems };

  let rollbackSteps = plan.rollbackSteps ?? [];
  let rollbackAllowed = validate(rollbackSteps).length === 0;
  for (const [index, step] of rollbackSteps.entries()) {
    if (!rollbackAllowed) break;
    rollbackAllowed =
      undoesFixStep({ index, step, fixSteps, createdResource }) &&
      (await check({ step, phase: 'rollback', fixSteps })) === null;
  }
  if (!rollbackAllowed) rollbackSteps = [];

  return {
    ok: true,
    value: {
      description: plan.description,
      risk: plan.risk,
      // Automatic rollback pairs rollbackSteps[i] with fixSteps[i]: a plan
      // with fewer rollback steps cannot undo every fix step.
      rollbackSupported:
        plan.rollbackSupported &&
        rollbackAllowed &&
        rollbackSteps.length >= fixSteps.length,
      readSteps,
      fixSteps,
      rollbackSteps,
    },
  };
}

/** Preview for a plan that only has manual steps. */
export function guidedPreview(plan: PlanInput) {
  return {
    currentState: plan.currentState,
    proposedState: {},
    description: plan.description,
    risk: plan.risk,
    apiCalls: [],
    guidedOnly: true,
    guidedSteps: plan.guidedSteps ?? [plan.reason ?? plan.description],
    rollbackSupported: false,
    requiresAcknowledgment: undefined,
  };
}

/**
 * Preview for a plan the policy refused. The refused requests are not shown:
 * they may carry instructions planted in the finding.
 */
export function refusedPlanPreview(params: {
  plan: PlanInput;
  remediation: string | null;
}) {
  return {
    ...guidedPreview(params.plan),
    description:
      'An automatic fix is not available: the generated plan did not pass the remediation safety checks.',
    guidedSteps: [
      params.remediation ??
        'Apply the fix manually in the cloud console, following the finding description.',
    ],
  };
}

/**
 * Preview for an approved plan: the exact requests, and the token that pins
 * execution to them. `accountId` names the connection's Azure subscriptions,
 * so the plan cannot run after the connection changes them.
 */
export function approvedPlanPreview(params: {
  organizationId: string;
  connectionId: string;
  checkResultId: string;
  remediationKey: string;
  accountId: string;
  remediation: string | null;
  plan: PlanInput;
  approvedPlan: ApprovedCloudPlan;
}) {
  const { plan, approvedPlan } = params;
  const approvalToken = signPlanApproval({
    organizationId: params.organizationId,
    connectionId: params.connectionId,
    checkResultId: params.checkResultId,
    remediationKey: params.remediationKey,
    accountId: params.accountId,
    region: CLOUD_PLAN_REGION,
    plan: approvedPlan,
  });
  if (approvalToken.length > MAX_APPROVAL_TOKEN_LENGTH) {
    return refusedPlanPreview({ plan, remediation: params.remediation });
  }
  return {
    currentState: plan.currentState,
    proposedState: plan.proposedState,
    description: approvedPlan.description,
    risk: approvedPlan.risk,
    apiCalls: approvedPlan.fixSteps.map(describeStep),
    guidedOnly: false,
    rollbackSupported: approvedPlan.rollbackSupported,
    requiresAcknowledgment: 'checkbox' as const,
    acknowledgmentMessage:
      'This fix will modify your Azure infrastructure. Please review the exact API requests above before proceeding.',
    plan: {
      readSteps: approvedPlan.readSteps,
      fixSteps: approvedPlan.fixSteps,
      rollbackSteps: approvedPlan.rollbackSteps,
    },
    planHash: hashApprovedPlan(approvedPlan),
    approvalToken,
  };
}
