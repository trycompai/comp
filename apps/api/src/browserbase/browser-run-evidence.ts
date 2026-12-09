/**
 * Browser-automation run screenshots, evaluations and logs are task evidence.
 * Callers without evidence:read keep the run metadata (ids, status,
 * timestamps, error summary) and get null in place of the evidence fields.
 */
export function redactBrowserRunEvidence<T extends object>(run: T): T {
  const stepRuns: unknown =
    'stepRuns' in run ? run.stepRuns : undefined;
  return {
    ...run,
    screenshotUrl: null,
    focusScreenshotUrl: null,
    evaluationStatus: null,
    evaluationReason: null,
    finalUrl: null,
    logs: null,
    ...(Array.isArray(stepRuns) && {
      stepRuns: stepRuns.map((stepRun: Record<string, unknown>) => ({
        ...stepRun,
        screenshotUrl: null,
        focusScreenshotUrl: null,
        evaluationStatus: null,
        evaluationReason: null,
      })),
    }),
  };
}

export function redactAutomationRunsEvidence<
  T extends { runs?: ReadonlyArray<{ stepRuns?: ReadonlyArray<Record<string, unknown>> }> },
>(automation: T): T {
  if (!automation.runs) return automation;
  return { ...automation, runs: automation.runs.map(redactBrowserRunEvidence) };
}
