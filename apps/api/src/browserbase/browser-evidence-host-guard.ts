type Stagehand = import('@browserbasehq/stagehand').Stagehand;
type GuardedPage = ReturnType<Stagehand['context']['pages']>[number];

interface RequestPausedEvent {
  requestId: string;
  frameId: string;
  request: { url: string };
}

const GUARD_POLL_MS = 250;
const NON_NETWORK_PAGES = new Set(['about:blank', '']);

/** Thrown when an evidence run reached, or tried to reach, a host outside the
 *  connection's site. The run is failed instead of captured. */
export class EvidenceHostViolationError extends Error {
  readonly code = 'evidence_host_violation';
  readonly blockedUrl: string;

  constructor(blockedUrl: string) {
    super(
      `The automation tried to leave the connection's site (${safeHost(blockedUrl) ?? 'an unknown page'}). The run was stopped and no evidence was captured.`,
    );
    this.name = 'EvidenceHostViolationError';
    this.blockedUrl = blockedUrl;
  }
}

function safeHost(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

function apexOf(host: string): string {
  return host.startsWith('www.') ? host.slice('www.'.length) : host;
}

/** The connection's host and the step's target host, each with its `www.`
 *  twin and sub-hosts. Taken from stored data, never from the page. */
export function allowedEvidenceHosts({
  profileHostname,
  targetUrl,
}: {
  profileHostname: string;
  targetUrl: string;
}): string[] {
  const hosts = [
    profileHostname.toLowerCase().replace(/\.$/, ''),
    safeHost(targetUrl),
  ].filter((host): host is string => Boolean(host));
  return Array.from(new Set(hosts.map(apexOf)));
}

export function isAllowedEvidenceUrl({
  url,
  allowedHosts,
}: {
  url: string;
  allowedHosts: string[];
}): boolean {
  if (NON_NETWORK_PAGES.has(url)) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  return allowedHosts.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  );
}

/**
 * Confines the browser to the allowed hosts while the agent runs. Every tab's
 * top-level document requests are intercepted over CDP and failed when they
 * leave the allowed hosts (links, redirects, form posts). A tab that still
 * shows another host (opened before its interception was installed) is closed.
 * Every refusal is recorded so the caller fails the run.
 */
export async function startEvidenceHostGuard({
  stagehand,
  allowedHosts,
}: {
  stagehand: Stagehand;
  allowedHosts: string[];
}): Promise<{ stop: () => Promise<void>; violations: () => string[] }> {
  const violations: string[] = [];
  const guarded = new Map<GuardedPage, () => Promise<void>>();
  let stopped = false;

  const isAllowed = (url: string) => isAllowedEvidenceUrl({ url, allowedHosts });
  const record = (url: string) => {
    if (!violations.includes(url)) violations.push(url);
  };

  const guardPage = async (page: GuardedPage) => {
    if (guarded.has(page)) return;
    const session = page.getSessionForFrame(page.mainFrameId());
    const handler = (event: RequestPausedEvent) => {
      const isTopLevel = event.frameId === page.mainFrameId();
      if (!isTopLevel || isAllowed(event.request.url)) {
        void session
          .send('Fetch.continueRequest', { requestId: event.requestId })
          .catch(() => undefined);
        return;
      }
      record(event.request.url);
      void session
        .send('Fetch.failRequest', {
          requestId: event.requestId,
          errorReason: 'BlockedByClient',
        })
        .catch(() => undefined);
    };
    guarded.set(page, async () => {
      session.off('Fetch.requestPaused', handler);
      await session.send('Fetch.disable').catch(() => undefined);
    });
    session.on('Fetch.requestPaused', handler);
    await session.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }],
    });
  };

  const tick = async (strict = false) => {
    for (const page of stagehand.context.pages()) {
      if (stopped) return;
      const url = page.url();
      if (!isAllowed(url)) {
        record(url);
        await page.close().catch(() => undefined);
        continue;
      }
      const install = guardPage(page);
      await (strict ? install : install.catch(() => undefined));
    }
  };

  // Installed on every open tab before the agent gets control.
  await tick(true);
  let inFlight: Promise<void> = Promise.resolve();
  const interval = setInterval(() => {
    inFlight = inFlight.then(
      () => tick(),
      () => tick(),
    );
  }, GUARD_POLL_MS);

  return {
    violations: () => [...violations],
    stop: async () => {
      clearInterval(interval);
      await inFlight.catch(() => undefined);
      stopped = true;
      await Promise.all(Array.from(guarded.values()).map((undo) => undo()));
    },
  };
}
