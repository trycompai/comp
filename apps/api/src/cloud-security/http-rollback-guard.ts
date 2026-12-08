/**
 * Rollback guards for the Azure REST executor.
 *
 * Rollback steps are model-written from finding text that identities in the
 * customer's cloud can influence. A DELETE may only remove a resource that this
 * remediation's own fix step newly created, never one that already existed.
 * A rollback runs only when every step passes the policy, which judges it
 * against the state the fix observed (storedObservedState()).
 */

interface HttpStep {
  method: string;
  url: string;
  body?: Record<string, unknown>;
  queryParams?: Record<string, string>;
}

/** Compare resource URLs by origin + path; query strings and a trailing slash are ignored. */
export function resourceUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return url;
  }
}

/**
 * URLs of resources Azure PUT steps newly created: ARM answered 201, or the
 * executor saw the resource missing right before the PUT (`created`), which
 * covers creates that ARM ran asynchronously (202, then polled).
 */
export function azureCreatedResourceUrls(
  results: {
    step: HttpStep;
    success: boolean;
    statusCode?: number;
    created?: boolean;
  }[],
): string[] {
  return results
    .filter(
      (r) =>
        r.success &&
        r.step.method === 'PUT' &&
        (r.statusCode === 201 || r.created === true),
    )
    .map((r) => resourceUrlKey(r.step.url));
}

/** True when an Azure fix step changed something (not a read, not 409 already-exists). */
export function azureStepChangedState(result: {
  step: HttpStep;
  success: boolean;
  statusCode?: number;
}): boolean {
  return (
    result.success && result.step.method !== 'GET' && result.statusCode !== 409
  );
}

export function isDeleteAllowed(
  step: HttpStep,
  deletableUrls: readonly string[] | undefined,
): boolean {
  return (deletableUrls ?? []).includes(resourceUrlKey(step.url));
}

/**
 * Split rollback steps into the ones that may run and the reasons the rest
 * were refused. Order is preserved. When the fix changed nothing, nothing is
 * undone. When `policy` (the rollback policy, judged against the state the
 * fix observed) refuses any step, no step is kept: a rollback that would be
 * refused is not offered.
 */
export function guardHttpRollbackSteps<T extends HttpStep>(params: {
  rollbackSteps: T[];
  createdResourceUrls: readonly string[];
  changedState: boolean;
  policy?: (step: T) => string | null;
}): { steps: T[]; refused: string[] } {
  if (params.rollbackSteps.length === 0) return { steps: [], refused: [] };
  if (!params.changedState) {
    return {
      steps: [],
      refused: [
        'The fix changed nothing (every step already existed), so there is nothing to undo',
      ],
    };
  }
  const steps: T[] = [];
  const refused: string[] = [];
  let policyRefused = false;
  params.rollbackSteps.forEach((step, i) => {
    if (
      step.method === 'DELETE' &&
      !isDeleteAllowed(step, params.createdResourceUrls)
    ) {
      refused.push(
        `Rollback step ${i + 1} (DELETE ${step.url}): deletes a resource this remediation did not create`,
      );
      return;
    }
    const problem = params.policy?.(step);
    if (problem) {
      policyRefused = true;
      refused.push(`Rollback step ${i + 1}: ${problem}`);
    } else {
      steps.push(step);
    }
  });
  return { steps: policyRefused ? [] : steps, refused };
}

/**
 * Re-checks a recorded action's stored rollback steps before any API call and
 * returns the created resource URLs its DELETEs may target. Actions stored
 * before the guard existed have no createdResourceUrls, so any DELETE they
 * hold is refused.
 */
export function checkStoredHttpRollback(params: {
  appliedState: Record<string, unknown> | null;
  rollbackSteps: HttpStep[];
}): string[] {
  const stored = params.appliedState?.createdResourceUrls;
  const createdResourceUrls = Array.isArray(stored)
    ? stored.filter((url): url is string => typeof url === 'string')
    : [];
  const { refused } = guardHttpRollbackSteps({
    rollbackSteps: params.rollbackSteps,
    createdResourceUrls,
    changedState: true,
  });
  if (refused.length > 0) {
    throw new Error(`Rollback refused: ${refused.join('; ')}`);
  }
  return createdResourceUrls;
}

/** The read responses a recorded fix observed, by resource; see observedState(). */
export function storedObservedState(
  appliedState: Record<string, unknown> | null,
): Map<string, unknown> {
  const stored = appliedState?.observedState;
  return new Map(
    stored && typeof stored === 'object' && !Array.isArray(stored)
      ? Object.entries(stored)
      : [],
  );
}

/**
 * The first step `check` refuses, as an execution error. A rollback is
 * checked as a whole before anything is sent: a half-undone fix is worse
 * than none.
 */
export async function firstRefusedStep<T>(
  steps: T[],
  check: (step: T) => string | null | Promise<string | null>,
): Promise<{ stepIndex: number; step: T; message: string } | undefined> {
  for (const [stepIndex, step] of steps.entries()) {
    const refused = await check(step);
    if (refused) {
      return {
        stepIndex,
        step,
        message: `Refused by the remediation policy: ${refused}`,
      };
    }
  }
}
