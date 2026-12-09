'use client';

export interface RemediationRequestStep {
  method: string;
  url: string;
  body?: Record<string, unknown>;
  queryParams?: Record<string, string>;
  purpose: string;
}

/** The exact cloud REST requests an approved fix sends, as returned by the preview. */
export interface RemediationRequestPlan {
  readSteps: RemediationRequestStep[];
  fixSteps: RemediationRequestStep[];
  rollbackSteps: RemediationRequestStep[];
}

function requestUrl(step: RemediationRequestStep): string {
  try {
    const url = new URL(step.url);
    for (const [key, value] of Object.entries(step.queryParams ?? {})) {
      url.searchParams.set(key, value);
    }
    return decodeURIComponent(`${url.host}${url.pathname}${url.search}`);
  } catch {
    return step.url;
  }
}

function StepList({ steps }: { steps: RemediationRequestStep[] }) {
  return (
    <ol className="space-y-2">
      {steps.map((step, i) => (
        <li key={i} className="min-w-0 rounded-md border bg-background p-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-[10px] font-semibold text-muted-foreground">{i + 1}.</span>
            <code className="text-[11px] font-semibold text-foreground">{step.method}</code>
            <code className="min-w-0 break-all text-[11px] text-foreground">
              {requestUrl(step)}
            </code>
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{step.purpose}</p>
          {step.body && Object.keys(step.body).length > 0 && (
            <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/50 px-2 py-1.5 font-mono text-[10px] leading-relaxed text-foreground">
              {JSON.stringify(step.body, null, 2)}
            </pre>
          )}
        </li>
      ))}
    </ol>
  );
}

/**
 * Every request in a cloud fix plan, with its exact body. Approving the fix
 * approves exactly these requests: execution sends this plan unchanged.
 */
export function RemediationRequestSteps({ plan }: { plan: RemediationRequestPlan }) {
  const sections = [
    { title: 'Changes that will be applied', steps: plan.fixSteps, open: true },
    { title: 'Reads of the current configuration', steps: plan.readSteps, open: false },
    {
      title: 'Rollback requests (sent if the fix fails partway, or when you roll back)',
      steps: plan.rollbackSteps,
      open: false,
    },
  ].filter((section) => section.steps.length > 0);

  return (
    <div className="space-y-2">
      {sections.map((section) => (
        <details key={section.title} open={section.open} className="text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground">
            {section.title} ({section.steps.length})
          </summary>
          <div className="mt-1.5">
            <StepList steps={section.steps} />
          </div>
        </details>
      ))}
    </div>
  );
}
