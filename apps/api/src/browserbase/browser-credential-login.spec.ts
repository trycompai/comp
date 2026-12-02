import {
  performCredentialLogin,
  reloginWithStoredCredentials,
} from './browser-credential-login';
import type { BrowserEvidenceSessionInput } from './browser-evidence-runner.service';
import type { BrowserbaseSessionService } from './browserbase-session.service';
import type { BrowserCredentialVaultAdapter } from './credential-vault';

type Stagehand = import('@browserbasehq/stagehand').Stagehand;

const VENDOR_ORIGIN = 'https://vendor.example.com';

// Only what the code reads: act(), observe(), the page and its main frame.
const originOf = (url: string) => new URL(url).origin;
const mainFrameTree = (url: string) =>
  Promise.resolve({
    frameTree: { frame: { id: 'main', url, securityOrigin: originOf(url) } },
  });
const makePage = (url = `${VENDOR_ORIGIN}/login`) => {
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
    frames: jest.fn(() => []),
    mainFrame: () => mainFrame,
    setUrl: (next: string) => {
      currentUrl = next;
    },
  };
};
// observe() answers with a fill of the instruction's one variable.
const observeField = (_: string, options: { variables: object }) =>
  Promise.resolve([
    {
      method: 'fill',
      arguments: [`%${Object.keys(options.variables)[0]}%`],
      selector: 'xpath=/html/body/form[1]/input[1]',
    },
  ]);
const makeStagehand = (page = makePage()) => ({
  page,
  act: jest.fn().mockResolvedValue(undefined),
  observe: jest.fn(observeField),
  context: { pages: () => [page] },
});
const makeSessions = (page: ReturnType<typeof makePage>) => ({
  ensureActivePage: jest.fn().mockResolvedValue(page),
});

const baseInput: BrowserEvidenceSessionInput = {
  organizationId: 'org_1',
  automationId: 'bau_1',
  runId: 'bar_1',
  targetUrl: 'https://vendor.example.com/app',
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

describe('performCredentialLogin', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('fills each field in its own action with secrets passed via variables', async () => {
    const stagehand = makeStagehand();
    const password = 'sup3r-s3cret-passphrase';

    const promise = performCredentialLogin({
      stagehand: stagehand as unknown as Stagehand,
      credentials: { username: 'alice', password, totpCode: '424242' },
      expectedOrigin: VENDOR_ORIGIN,
      log: jest.fn(),
    });
    await jest.runAllTimersAsync();
    await promise;

    // act() does one thing per call, so username, password and the code are
    // each their own step (a single combined instruction would only fill one).
    const calls = stagehand.observe.mock.calls;
    const findCall = (needle: string) =>
      calls.find(([instruction]) => instruction.includes(needle));

    // Each secret-carrying observe also pins the page the origin guard verified.
    expect(findCall('%username%')?.[1]).toMatchObject({
      variables: { username: 'alice' },
      page: expect.objectContaining({ url: expect.any(Function) }),
    });
    expect(findCall('%password%')?.[1]).toMatchObject({
      variables: { password },
    });
    expect(findCall('%code%')?.[1]).toMatchObject({
      variables: { code: '424242' },
    });
    expect(stagehand.page.fill.mock.calls).toEqual([
      ['alice'],
      [password],
      ['424242'],
    ]);

    // No raw secret value may appear in any instruction sent to the LLM.
    const instructions = [
      ...calls.map(([instruction]) => instruction),
      ...(stagehand.act.mock.calls as [string][]).map(([i]) => i),
    ];
    for (const instruction of instructions) {
      expect(instruction).not.toContain(password);
      expect(instruction).not.toContain('alice');
      expect(instruction).not.toContain('424242');
    }
  });

  it('switches a passkey prompt to the authenticator-code method when a code is stored', async () => {
    const stagehand = makeStagehand();

    const promise = performCredentialLogin({
      stagehand: stagehand as unknown as Stagehand,
      credentials: { username: 'alice', password: 'pw', totpCode: '424242' },
      expectedOrigin: VENDOR_ORIGIN,
      log: jest.fn(),
    });
    await jest.runAllTimersAsync();
    await promise;

    // With a code to fill and no human present, we auto-switch off a passkey so
    // the code field appears, then enter the stored code. Reaching the code field
    // can take two clicks, and act() does one thing per call, so it's two steps:
    // first reveal the other options, then choose the authenticator/code method.
    const calls = stagehand.act.mock.calls as [string, unknown?][];
    const revealCall = calls.find(
      ([instruction]) =>
        instruction.includes('passkey') && instruction.includes('More options'),
    );
    const selectCall = calls.find(([instruction]) =>
      instruction.includes('authenticator app'),
    );
    expect(revealCall).toBeDefined();
    expect(selectCall).toBeDefined();
  });

  it('reveals other sign-in methods without choosing one when a passkey blocks a take-over', async () => {
    const stagehand = makeStagehand();

    const promise = performCredentialLogin({
      stagehand: stagehand as unknown as Stagehand,
      credentials: { username: 'alice', password: 'pw' }, // no stored code → human take-over
      expectedOrigin: VENDOR_ORIGIN,
      log: jest.fn(),
    });
    await jest.runAllTimersAsync();
    await promise;

    // With no code to fill, a human takes over — we only surface the other
    // methods and never pick one, so the user chooses what they can complete.
    const calls = stagehand.act.mock.calls as [string, unknown?][];
    const revealCall = calls.find(
      ([instruction]) =>
        instruction.includes('passkey') &&
        instruction.includes('More options') &&
        instruction.includes('do NOT select'),
    );
    expect(revealCall).toBeDefined();
    // And it must NOT pick a method for them (no authenticator-app selection).
    const forcedSelect = calls.find(([instruction]) =>
      instruction.includes('authenticator app'),
    );
    expect(forcedSelect).toBeUndefined();
  });
});

describe('reloginWithStoredCredentials', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const runRelogin = async (args: {
    stagehand: ReturnType<typeof makeStagehand>;
    sessions: ReturnType<typeof makeSessions>;
    vault: BrowserCredentialVaultAdapter;
    verifyLoggedIn: jest.Mock;
  }) => {
    const promise = reloginWithStoredCredentials({
      stagehand: args.stagehand as unknown as Stagehand,
      sessions: args.sessions as unknown as BrowserbaseSessionService,
      vault: args.vault,
      input: baseInput,
      verifyLoggedIn: args.verifyLoggedIn,
      log: jest.fn(),
    });
    await jest.runAllTimersAsync();
    return promise;
  };

  it('does not attempt a login when no credentials are stored', async () => {
    const stagehand = makeStagehand();
    const page = makePage();
    const vault: BrowserCredentialVaultAdapter = {
      resolveCredentialReference: jest.fn().mockResolvedValue(null),
    };

    const result = await runRelogin({
      stagehand,
      sessions: makeSessions(page),
      vault,
      verifyLoggedIn: jest.fn().mockResolvedValue(false),
    });

    expect(result.isLoggedIn).toBe(false);
    expect(result.reason).toMatch(/no stored credentials/i);
    expect(stagehand.act).not.toHaveBeenCalled();
  });

  it('signs in and verifies on the landing page without forcing a return to the URL', async () => {
    const stagehand = makeStagehand();
    const page = makePage();
    const vault: BrowserCredentialVaultAdapter = {
      resolveCredentialReference: jest
        .fn()
        .mockResolvedValue({ username: 'alice', password: 'pw' }),
    };

    const result = await runRelogin({
      stagehand,
      sessions: makeSessions(page),
      vault,
      verifyLoggedIn: jest.fn().mockResolvedValue(true),
    });

    expect(result.isLoggedIn).toBe(true);
    expect(stagehand.act).toHaveBeenCalled();
    // We stay on the post-login landing page and verify there — navigating back
    // to the entered URL can return to a login page and read as a failed sign-in.
    expect(page.goto).not.toHaveBeenCalled();
  });

  it('retries once with a freshly resolved TOTP code', async () => {
    const stagehand = makeStagehand();
    const page = makePage();
    const resolveCredentialReference = jest
      .fn()
      .mockResolvedValueOnce({
        username: 'alice',
        password: 'pw',
        totpCode: '111111',
      })
      .mockResolvedValueOnce({
        username: 'alice',
        password: 'pw',
        totpCode: '222222',
      });
    const vault: BrowserCredentialVaultAdapter = { resolveCredentialReference };
    const verifyLoggedIn = jest
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const result = await runRelogin({
      stagehand,
      sessions: makeSessions(page),
      vault,
      verifyLoggedIn,
    });

    expect(result.isLoggedIn).toBe(true);
    // Resolving twice proves the second attempt used a freshly generated code.
    expect(resolveCredentialReference).toHaveBeenCalledTimes(2);
  });

  it('gives up (user action required) when sign-in never authenticates', async () => {
    const stagehand = makeStagehand();
    const page = makePage();
    const vault: BrowserCredentialVaultAdapter = {
      resolveCredentialReference: jest
        .fn()
        .mockResolvedValue({ username: 'alice', password: 'pw' }),
    };

    const result = await runRelogin({
      stagehand,
      sessions: makeSessions(page),
      vault,
      verifyLoggedIn: jest.fn().mockResolvedValue(false),
    });

    expect(result.isLoggedIn).toBe(false);
    expect(result.reason).toMatch(/user action/i);
  });
});
