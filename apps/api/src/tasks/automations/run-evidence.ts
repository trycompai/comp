/**
 * Evidence-automation run outputs, logs and evaluations are task evidence.
 * Callers without evidence:read keep the run metadata (ids, status,
 * timestamps, error summary) and get null in place of the evidence fields.
 */
export function redactEvidenceAutomationRun<T extends object>(run: T): T {
  return {
    ...run,
    logs: null,
    output: null,
    evaluationStatus: null,
    evaluationReason: null,
  };
}
