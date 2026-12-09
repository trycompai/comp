import {
  allowedEvidenceHosts,
  isAllowedEvidenceUrl,
  startEvidenceHostGuard,
} from './browser-evidence-host-guard';
import { selectEvidencePage } from './browser-evidence-page';

type Handler = (event: {
  requestId: string;
  frameId: string;
  request: { url: string };
}) => void;

function fakePage(initialUrl: string) {
  let url = initialUrl;
  const handlers: Handler[] = [];
  const sent: Array<{ method: string; params?: object }> = [];
  const session = {
    on: (_event: string, handler: Handler) => handlers.push(handler),
    off: jest.fn(),
    send: jest.fn(async (method: string, params?: object) => {
      sent.push({ method, params });
    }),
  };
  const page = {
    url: () => url,
    mainFrameId: () => 'main',
    getSessionForFrame: () => session,
    close: jest.fn(async () => undefined),
  };
  return {
    page,
    sent,
    setUrl: (next: string) => {
      url = next;
    },
    navigate: (target: string, frameId = 'main') =>
      handlers.forEach((handler) =>
        handler({ requestId: target, frameId, request: { url: target } }),
      ),
  };
}

function fakeStagehand(pages: Array<ReturnType<typeof fakePage>['page']>) {
  return { context: { pages: () => pages } } as never;
}

const allowedHosts = allowedEvidenceHosts({
  profileHostname: 'github.com',
  targetUrl: 'https://www.github.com/acme/repo/settings',
});

describe('evidence host confinement', () => {
  it('allows the connection host family and refuses other sites', () => {
    expect(isAllowedEvidenceUrl({ url: 'https://github.com/x', allowedHosts })).toBe(true);
    expect(isAllowedEvidenceUrl({ url: 'https://api.github.com/x', allowedHosts })).toBe(true);
    expect(isAllowedEvidenceUrl({ url: 'about:blank', allowedHosts })).toBe(true);
    expect(isAllowedEvidenceUrl({ url: 'https://evil.com/github.com', allowedHosts })).toBe(false);
    expect(isAllowedEvidenceUrl({ url: 'https://github.com.evil.com/', allowedHosts })).toBe(false);
    expect(isAllowedEvidenceUrl({ url: 'https://gitlab.com/', allowedHosts })).toBe(false);
    expect(isAllowedEvidenceUrl({ url: 'javascript:alert(1)', allowedHosts })).toBe(false);
  });

  it('fails top-level navigations to other hosts and records them', async () => {
    const tab = fakePage('https://github.com/acme');
    const guard = await startEvidenceHostGuard({
      stagehand: fakeStagehand([tab.page]),
      allowedHosts,
    });

    expect(tab.sent[0]).toEqual({
      method: 'Fetch.enable',
      params: {
        patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }],
      },
    });

    tab.navigate('https://github.com/acme/settings');
    tab.navigate('https://attacker.example/steal');
    tab.navigate('https://widget.example/frame', 'child');
    await guard.stop();

    expect(tab.sent).toEqual(
      expect.arrayContaining([
        { method: 'Fetch.continueRequest', params: { requestId: 'https://github.com/acme/settings' } },
        {
          method: 'Fetch.failRequest',
          params: { requestId: 'https://attacker.example/steal', errorReason: 'BlockedByClient' },
        },
        { method: 'Fetch.continueRequest', params: { requestId: 'https://widget.example/frame' } },
        { method: 'Fetch.disable', params: undefined },
      ]),
    );
    expect(guard.violations()).toEqual(['https://attacker.example/steal']);
  });

  it('closes a tab that is already on another host and records it', async () => {
    const home = fakePage('https://github.com/acme');
    const popup = fakePage('https://other-vendor.example/admin');
    const guard = await startEvidenceHostGuard({
      stagehand: fakeStagehand([home.page, popup.page]),
      allowedHosts,
    });
    await guard.stop();

    expect(popup.page.close).toHaveBeenCalled();
    expect(guard.violations()).toEqual(['https://other-vendor.example/admin']);
  });

  it('never selects an off-host tab as the evidence page', () => {
    const initial = { url: () => 'https://github.com/acme' };
    const offHost = { url: () => 'https://other-vendor.example/' };

    const selected = selectEvidencePage({
      pages: [initial, offHost],
      initialPage: initial,
      targetUrl: 'https://github.com/acme',
      allowedHosts,
      isClosed: () => false,
    });

    expect(selected).toBe(initial);
  });
});
