type Stagehand = import('@browserbasehq/stagehand').Stagehand;
type GuardedPage = ReturnType<Stagehand['context']['pages']>[number];
interface GuardSession {
  send(method: string, params?: object): Promise<unknown>;
  on(event: string, handler: (event: RequestPausedEvent) => void): void;
  off(event: string, handler: (event: RequestPausedEvent) => void): void;
}

interface RequestPausedEvent {
  requestId: string;
  frameId: string;
  resourceType?: string;
  request: { url: string };
}

interface AttachedToTargetEvent {
  sessionId: string;
  targetInfo: { targetId: string; type: string };
}

const NON_NETWORK_PAGES = new Set(['about:blank', '']);
const GUARDED_TARGET_TYPES = new Set(['page', 'iframe']);
const DOCUMENT_PATTERN = {
  urlPattern: '*',
  resourceType: 'Document',
  requestStage: 'Request',
};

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
 * Confines the browser to the allowed hosts until `stop` is called. Every
 * document request (top-level navigations, redirects, form submissions, popups
 * and child frames) is intercepted over CDP and failed when it leaves the
 * allowed hosts. New tabs and out-of-process frames are paused at start by
 * Stagehand's auto-attach (`waitForDebuggerOnStart`); interception is enabled
 * on them synchronously from `Target.attachedToTarget`, so it is queued before
 * Stagehand resumes the target and before its first request. A refused
 * top-level navigation is recorded so the caller fails the run. Sub-resource
 * requests (scripts, images, XHR/fetch) are not intercepted.
 */
export async function startEvidenceHostGuard({
  stagehand,
  allowedHosts,
}: {
  stagehand: Stagehand;
  allowedHosts: string[];
}): Promise<{ stop: () => Promise<void>; violations: () => string[] }> {
  const violations: string[] = [];
  const undos: Array<() => Promise<void>> = [];
  const guardedSessions = new Set<GuardSession>();
  const conn = stagehand.context.conn;
  let stopped = false;

  const isAllowed = (url: string) => isAllowedEvidenceUrl({ url, allowedHosts });
  const record = (url: string) => {
    if (!violations.includes(url)) violations.push(url);
  };

  /** Registers the handler and sends Fetch.enable synchronously, so the
   *  command is queued before anything else is sent on the session. */
  const guardSession = ({
    session,
    topFrameId,
  }: {
    session: GuardSession;
    topFrameId: string | null;
  }): Promise<unknown> => {
    if (guardedSessions.has(session)) return Promise.resolve();
    guardedSessions.add(session);
    const handler = (event: RequestPausedEvent) => {
      if (!stopped && !isAllowed(event.request.url)) {
        if (topFrameId !== null && event.frameId === topFrameId) {
          record(event.request.url);
        }
        void session
          .send('Fetch.failRequest', {
            requestId: event.requestId,
            errorReason: 'BlockedByClient',
          })
          .catch(() => undefined);
        return;
      }
      void session
        .send('Fetch.continueRequest', { requestId: event.requestId })
        .catch(() => undefined);
    };
    session.on('Fetch.requestPaused', handler);
    undos.push(async () => {
      session.off('Fetch.requestPaused', handler);
      await session.send('Fetch.disable').catch(() => undefined);
    });
    return session.send('Fetch.enable', { patterns: [DOCUMENT_PATTERN] });
  };

  const onAttached = (event: AttachedToTargetEvent) => {
    if (stopped) return;
    if (!GUARDED_TARGET_TYPES.has(event.targetInfo.type)) return;
    const session = conn.getSession(event.sessionId);
    if (!session) return;
    // A page target's main frame id is its target id; every frame of an
    // iframe target is a child frame.
    const topFrameId =
      event.targetInfo.type === 'page' ? event.targetInfo.targetId : null;
    void guardSession({ session, topFrameId }).catch(() => undefined);
  };
  conn.on('Target.attachedToTarget', onAttached);

  // Installed on every open tab before the agent gets control.
  for (const page of stagehand.context.pages()) {
    const url = page.url();
    if (!isAllowed(url)) {
      record(url);
      await page.close().catch(() => undefined);
      continue;
    }
    await guardSession({
      session: page.getSessionForFrame(page.mainFrameId()),
      topFrameId: page.mainFrameId(),
    });
  }

  return {
    violations: () => [...violations],
    stop: async () => {
      if (stopped) return;
      stopped = true;
      conn.off('Target.attachedToTarget', onAttached);
      await Promise.all(undos.map((undo) => undo()));
    },
  };
}
