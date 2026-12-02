import {
  performCredentialLogin,
  reloginWithStoredCredentials,
} from './browser-credential-login';
import type { BrowserEvidenceSessionInput } from './browser-evidence-runner.service';
import { UnexpectedPageOriginError } from './browser-expected-origin';
import type { BrowserbaseSessionService } from './browserbase-session.service';
import type { BrowserCredentialVaultAdapter } from './credential-vault';

type Stagehand = import('@browserbasehq/stagehand').Stagehand;

const VENDOR_ORIGIN = 'https://vendor.example.com';
const HOSTILE_URL = 'https://vendor-login.example.net/session';

const attachedSession = (frameId: string) => ({
  send: jest.fn(() =>
    Promise.resolve({ frameTree: { frame: { id: frameId } } }),
  ),
});

const makeFrame = (input: { href: string; hasField: boolean }) => ({
  frameId: 'frame_widget',
  session: attachedSession('frame_widget'),
  evaluate: jest.fn(() =>
    Promise.resolve({
      href: input.href,
      origin: new URL(input.href).origin,
      focused: false,
      field: input.hasField,
    }),
  ),
});

const unreadableFrame = () => ({
  frameId: 'frame_unreadable',
  session: attachedSession('frame_unreadable'),
  evaluate: jest.fn(() => Promise.reject(new Error('frame detached'))),
});

interface FakeFrame {
  frameId: string;
  session: { send: jest.Mock };
  evaluate: jest.Mock;
}

const originOf = (url: string) => new URL(url).origin;
const mainFrameTree = (url: string) =>
  Promise.resolve({
    frameTree: { frame: { id: 'main', url, securityOrigin: originOf(url) } },
  });
const makePage = ({
  url = `${VENDOR_ORIGIN}/login`,
  frames = [] as FakeFrame[],
} = {}) => {
  let currentUrl = url;
  const fill = jest.fn().mockResolvedValue(undefined);
  const mainFrame = {
    frameId: 'main',
    session: { send: jest.fn(() => mainFrameTree(currentUrl)) },
    locator: jest.fn(() => ({ fill })),
  };
  return {
    fill,
    goto: jest.fn().mockResolvedValue(undefined),
    url: jest.fn(() => currentUrl),
    frames: jest.fn(() => frames),
    mainFrame: () => mainFrame,
    setUrl: (next: string) => {
      currentUrl = next;
    },
  };
};

type FakePage = ReturnType<typeof makePage>;

// observe() answers with a fill of the instruction's one variable.
const observeField = (_: string, options: { variables: object }) =>
  Promise.resolve([
    {
      method: 'fill',
      arguments: [`%${Object.keys(options.variables)[0]}%`],
      selector: 'xpath=/html/body/form[1]/input[1]',
    },
  ]);

const makeStagehand = (page: FakePage) => ({
  act: jest.fn().mockResolvedValue(undefined),
  observe: jest.fn(observeField),
  context: { pages: () => [page] },
});

const baseInput: BrowserEvidenceSessionInput = {
  organizationId: 'org_1',
  automationId: 'bau_1',
  runId: 'bar_1',
  targetUrl: `${VENDOR_ORIGIN}/app`,
  instruction: 'capture evidence',
  profile: {
    id: 'bap_1',
    hostname: 'vendor.example.com',
    contextId: 'ctx_1',
    vaultProvider: '1password',
    vaultExternalItemRef: 'op://v/i',
    vaultConnectionId: 'v',
  },
  sessionId: 'sess_1',
};

const FULL_CREDENTIALS = {
  username: 'alice',
  password: 'pw-s3cret',
  totpCode: '424242',
};

/** The secret values that reached the page. */
const typedSecrets = (page: FakePage): string[] =>
  (page.fill.mock.calls as [string][]).map(([value]) => value);

const startLogin = (input: {
  stagehand: ReturnType<typeof makeStagehand>;
  credentials?: typeof FULL_CREDENTIALS;
  expectedOrigin?: string;
}) => {
  const promise = performCredentialLogin({
    stagehand: input.stagehand as unknown as Stagehand,
    credentials: input.credentials ?? FULL_CREDENTIALS,
    expectedOrigin: input.expectedOrigin ?? VENDOR_ORIGIN,
    log: jest.fn(),
  });
  // Attach the rejection handler before timers advance, so a refusal is never an
  // unhandled rejection.
  const assertion = expect(promise).rejects.toBeInstanceOf(
    UnexpectedPageOriginError,
  );
  return { promise, assertion };
};

describe('performCredentialLogin origin guard', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('refuses the password once the page has left the connection host', async () => {
    const page = makePage();
    const stagehand = makeStagehand(page);
    page.fill.mockImplementation((value: string) => {
      if (value === FULL_CREDENTIALS.username) page.setUrl(HOSTILE_URL);
      return Promise.resolve();
    });

    const { assertion } = startLogin({ stagehand });
    await jest.runAllTimersAsync();
    await assertion;

    // The secret is never handed to the page — not merely "the field stayed empty".
    expect(typedSecrets(page)).toEqual([FULL_CREDENTIALS.username]);
  });

  it('refuses every field when the page is already off the connection host', async () => {
    const page = makePage({ url: HOSTILE_URL });
    const stagehand = makeStagehand(page);

    const { assertion } = startLogin({ stagehand });
    await jest.runAllTimersAsync();
    await assertion;

    expect(typedSecrets(page)).toEqual([]);
  });

  it.each([
    `${VENDOR_ORIGIN}/login`,
    `https://www.vendor.example.com/signin`,
    `https://login.vendor.example.com/oauth2/authorize`,
  ])(
    'fills when the page is on the connection host family (%s)',
    async (url) => {
      const page = makePage({ url });
      const stagehand = makeStagehand(page);

      const promise = performCredentialLogin({
        stagehand: stagehand as unknown as Stagehand,
        credentials: FULL_CREDENTIALS,
        expectedOrigin: VENDOR_ORIGIN,
        log: jest.fn(),
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(typedSecrets(page)).toEqual([
        FULL_CREDENTIALS.username,
        FULL_CREDENTIALS.password,
        FULL_CREDENTIALS.totpCode,
      ]);
    },
  );

  it.each([
    ['the twin domain', 'https://vendor.example.com.evil.net/login'],
    ['a downgrade to http', 'http://vendor.example.com/login'],
    ['a non-default port', 'https://vendor.example.com:8443/login'],
    ['a blank page', 'about:blank'],
  ])('refuses to type on %s', async (_label, url) => {
    const page = makePage({ url });
    const stagehand = makeStagehand(page);

    const { assertion } = startLogin({ stagehand });
    await jest.runAllTimersAsync();
    await assertion;

    expect(typedSecrets(page)).toEqual([]);
  });

  it('refuses when a cross-origin frame holds the credential field', async () => {
    const frame = makeFrame({
      href: 'https://vendor.example.net/widget',
      hasField: true,
    });
    const page = makePage({ frames: [frame] });
    const stagehand = makeStagehand(page);

    const { assertion } = startLogin({ stagehand });
    await jest.runAllTimersAsync();
    await assertion;

    expect(typedSecrets(page)).toEqual([]);
  });

  it.each([
    [
      'a text field on another host',
      () =>
        makeFrame({ href: 'https://widget.example.net/form', hasField: true }),
    ],
    ['a frame it cannot read', unreadableFrame],
  ])('types no secret when the page embeds %s', async (_label, frame) => {
    const page = makePage({ frames: [frame()] });
    const stagehand = makeStagehand(page);

    const { assertion } = startLogin({ stagehand });
    await jest.runAllTimersAsync();
    await assertion;

    expect(typedSecrets(page)).toEqual([]);
  });

  it('fills when the cross-origin frame has no credential field', async () => {
    const frame = makeFrame({
      href: 'https://www.google.com/recaptcha/embed',
      hasField: false,
    });
    const page = makePage({ frames: [frame] });
    const stagehand = makeStagehand(page);

    const promise = performCredentialLogin({
      stagehand: stagehand as unknown as Stagehand,
      credentials: FULL_CREDENTIALS,
      expectedOrigin: VENDOR_ORIGIN,
      log: jest.fn(),
    });
    await jest.runAllTimersAsync();
    await promise;

    expect(typedSecrets(page)).toContain(FULL_CREDENTIALS.password);
  });
});

describe('reloginWithStoredCredentials origin guard', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('fails closed into a reconnect when the page leaves the connection host', async () => {
    const page = makePage();
    const stagehand = makeStagehand(page);
    page.fill.mockImplementation((value: string) => {
      if (value === FULL_CREDENTIALS.username) page.setUrl(HOSTILE_URL);
      return Promise.resolve();
    });
    const verifyLoggedIn = jest.fn().mockResolvedValue(true);
    const vault: BrowserCredentialVaultAdapter = {
      resolveCredentialReference: jest.fn().mockResolvedValue(FULL_CREDENTIALS),
    };

    const promise = reloginWithStoredCredentials({
      stagehand: stagehand as unknown as Stagehand,
      sessions: {
        ensureActivePage: jest.fn().mockResolvedValue(page),
      } as unknown as BrowserbaseSessionService,
      vault,
      input: baseInput,
      verifyLoggedIn,
      log: jest.fn(),
    });
    await jest.runAllTimersAsync();
    const result = await promise;

    expect(result.isLoggedIn).toBe(false);
    expect(result.reason).toMatch(/saved credentials/i);
    expect(result.reason).toContain('vendor-login.example.net');
    expect(verifyLoggedIn).not.toHaveBeenCalled();
  });
});
