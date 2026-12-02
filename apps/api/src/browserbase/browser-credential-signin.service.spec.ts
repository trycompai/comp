import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { BrowserAuthProfileService } from './browser-auth-profile.service';
import { BrowserCredentialSigninService } from './browser-credential-signin.service';
import { UnexpectedPageOriginError } from './browser-expected-origin';
import { resolveBrowserCredentialVaultAdapter } from './browser-credential-vault.factory';
import type { BrowserbaseSessionService } from './browserbase-session.service';

// Avoid instantiating the real Prisma client at import time (the service pulls
// in the profile service, which imports @db). Collaborators are mocked below.
jest.mock('@db', () => ({ db: {} }));

jest.mock('./browser-credential-vault.factory', () => ({
  resolveBrowserCredentialVaultAdapter: jest.fn(),
}));

const mockedResolveVault = resolveBrowserCredentialVaultAdapter as jest.Mock;

const profile = {
  id: 'prof_1',
  organizationId: 'org_1',
  hostname: 'app.example.com',
  contextId: 'ctx_1',
  vaultProvider: '1password',
  vaultExternalItemRef: 'op://vault/item',
  vaultConnectionId: 'vault',
};

// `extract` classifies the page — return { state: <SignInOutcome> } per call.
function makeSessions(extract: jest.Mock, act: jest.Mock) {
  let currentUrl = 'https://app.example.com/home';
  const page = {
    goto: jest.fn().mockResolvedValue(undefined),
    url: jest.fn(() => currentUrl),
    frames: jest.fn(() => []),
    setUrl: (next: string) => {
      currentUrl = next;
    },
  };
  return {
    createStagehand: jest.fn().mockResolvedValue({
      extract,
      act,
      observe: jest.fn().mockResolvedValue([]),
      context: { pages: () => [page] },
    }),
    ensureActivePage: jest.fn().mockResolvedValue(page),
    page,
    safeCloseStagehand: jest.fn().mockResolvedValue(undefined),
    closeSession: jest.fn().mockResolvedValue(undefined),
    getActivePageLiveViewUrl: jest
      .fn()
      .mockResolvedValue('https://live-view/current'),
  };
}

function makeProfiles(found: typeof profile | null) {
  return {
    getProfile: jest.fn().mockResolvedValue(found),
    markVerified: jest.fn().mockResolvedValue(found),
    markNeedsReauth: jest.fn().mockResolvedValue(found),
    recordSignInAttempt: jest.fn().mockResolvedValue(undefined),
    // No-op by default (matching host); a specific test overrides it to throw.
    assertUrlMatchesProfileHostname: jest.fn(),
  };
}

const input = {
  organizationId: 'org_1',
  profileId: 'prof_1',
  url: 'https://app.example.com',
  sessionId: 'sess_1',
};

const withCredentials = (creds: Record<string, unknown> | null) =>
  mockedResolveVault.mockReturnValue({
    resolveCredentialReference: jest.fn().mockResolvedValue(creds),
  });

describe('BrowserCredentialSigninService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockedResolveVault.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  const run = async (
    sessions: ReturnType<typeof makeSessions>,
    profiles: ReturnType<typeof makeProfiles>,
  ) => {
    const service = new BrowserCredentialSigninService(
      sessions as unknown as BrowserbaseSessionService,
      profiles as unknown as BrowserAuthProfileService,
    );
    const promise = service.signInWithStoredCredentials(input);
    await jest.runAllTimersAsync();
    return promise;
  };

  it('connects to the given session and never closes it', async () => {
    const extract = jest.fn().mockResolvedValue({ state: 'logged_in' });
    const sessions = makeSessions(
      extract,
      jest.fn().mockResolvedValue(undefined),
    );
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'u', password: 'p' });

    await run(sessions, profiles);

    expect(sessions.createStagehand).toHaveBeenCalledWith('sess_1');
    // Release our automation handle, but leave the session open for the user.
    expect(sessions.safeCloseStagehand).toHaveBeenCalledTimes(1);
    expect(sessions.closeSession).not.toHaveBeenCalled();
  });

  it('marks verified without re-entering credentials when already signed in', async () => {
    const extract = jest.fn().mockResolvedValue({ state: 'logged_in' });
    const act = jest.fn().mockResolvedValue(undefined);
    const sessions = makeSessions(extract, act);
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'u', password: 'p' });

    const result = await run(sessions, profiles);

    expect(result.isLoggedIn).toBe(true);
    expect(profiles.markVerified).toHaveBeenCalledTimes(1);
    expect(act).not.toHaveBeenCalled(); // already in — no navigation or fill
  });

  it('signs in with stored credentials and marks verified', async () => {
    const extract = jest
      .fn()
      .mockResolvedValueOnce({ state: 'unknown' })
      .mockResolvedValue({ state: 'logged_in' });
    const act = jest.fn().mockResolvedValue(undefined);
    const sessions = makeSessions(extract, act);
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'user@x.com', password: 'secret' });

    const result = await run(sessions, profiles);

    expect(result.isLoggedIn).toBe(true);
    // The authenticated landing page is returned so runs can target it directly.
    expect(result.homeUrl).toBe('https://app.example.com/home');
    expect(act).toHaveBeenCalled(); // navigate to sign-in + fill
    expect(profiles.markVerified).toHaveBeenCalledTimes(1);
    expect(profiles.markNeedsReauth).not.toHaveBeenCalled();
    // The outcome is persisted for support debugging.
    expect(profiles.recordSignInAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'logged_in' }),
    );
  });

  it('reports invalid credentials as a failure and marks needs-reauth', async () => {
    const extract = jest
      .fn()
      .mockResolvedValueOnce({ state: 'unknown' })
      .mockResolvedValue({ state: 'invalid_credentials' });
    const sessions = makeSessions(
      extract,
      jest.fn().mockResolvedValue(undefined),
    );
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'user@x.com', password: 'wrong' });

    const result = await run(sessions, profiles);

    expect(result.isLoggedIn).toBe(false);
    expect(result.failure).toBe('invalid_credentials');
    expect(profiles.markNeedsReauth).toHaveBeenCalledTimes(1);
    expect(profiles.markVerified).not.toHaveBeenCalled();
    // The failure reason is persisted for support debugging.
    expect(profiles.recordSignInAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'invalid_credentials' }),
    );
    // Session stays open so the user can take over.
    expect(sessions.closeSession).not.toHaveBeenCalled();
  });

  it('reports needs_2fa when a two-factor prompt blocks an account with no seed', async () => {
    const extract = jest
      .fn()
      .mockResolvedValueOnce({ state: 'unknown' })
      .mockResolvedValue({ state: 'needs_2fa' });
    const sessions = makeSessions(
      extract,
      jest.fn().mockResolvedValue(undefined),
    );
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'user@x.com', password: 'secret' }); // no totpCode

    const result = await run(sessions, profiles);

    expect(result.isLoggedIn).toBe(false);
    expect(result.failure).toBe('needs_2fa');
    expect(profiles.markNeedsReauth).toHaveBeenCalledTimes(1);
  });

  it('classifies the verification method for a take-over so the UI can guide the user', async () => {
    // 1) already-signed-in check → not in; 2) post-sign-in outcome → needs_2fa;
    // 3) how the page verifies → a passkey the user can switch away from.
    const extract = jest
      .fn()
      .mockResolvedValueOnce({ state: 'unknown' })
      .mockResolvedValueOnce({ state: 'needs_2fa' })
      .mockResolvedValueOnce({ method: 'passkey' });
    const sessions = makeSessions(
      extract,
      jest.fn().mockResolvedValue(undefined),
    );
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'user@x.com', password: 'secret' }); // no totpCode

    const result = await run(sessions, profiles);

    expect(result.failure).toBe('needs_2fa');
    expect(result.twoFactorMethod).toBe('passkey');
  });

  it('classifies a passkey prompt that lands as an unclear outcome (GitHub webauthn)', async () => {
    // GitHub's passkey step asks for a key, not a code, so the outcome classifier
    // can return 'unknown' — we still read the method so the panel guides the user.
    const extract = jest
      .fn()
      .mockResolvedValueOnce({ state: 'unknown' })
      .mockResolvedValueOnce({ state: 'unknown' })
      .mockResolvedValueOnce({ method: 'passkey' });
    const sessions = makeSessions(
      extract,
      jest.fn().mockResolvedValue(undefined),
    );
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'user@x.com', password: 'secret' });

    const result = await run(sessions, profiles);

    expect(result.failure).toBe('unknown');
    expect(result.twoFactorMethod).toBe('passkey');
  });

  it('re-points the live view after the sign-in attempt so a 2FA take-over sees the right tab', async () => {
    const extract = jest
      .fn()
      .mockResolvedValueOnce({ state: 'unknown' })
      .mockResolvedValue({ state: 'needs_2fa' });
    const sessions = makeSessions(
      extract,
      jest.fn().mockResolvedValue(undefined),
    );
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'user@x.com', password: 'secret' }); // no code → manual 2FA
    const onLiveView = jest.fn();
    const service = new BrowserCredentialSigninService(
      sessions as unknown as BrowserbaseSessionService,
      profiles as unknown as BrowserAuthProfileService,
    );

    const promise = service.signInWithStoredCredentials({
      ...input,
      onLiveView,
    });
    await jest.runAllTimersAsync();
    const result = await promise;

    expect(result.failure).toBe('needs_2fa');
    // Emitted after navigateToSignIn AND again after the sign-in attempt — so the
    // iframe follows to the 2FA page instead of staying on the pre-submit login
    // tab (the reported "your turn, but I can't see the code field" bug).
    expect(onLiveView.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('fails closed when the page leaves the connection host before the fill', async () => {
    const extract = jest.fn().mockResolvedValue({ state: 'unknown' });
    const act = jest.fn().mockResolvedValue(undefined);
    const sessions = makeSessions(extract, act);
    const profiles = makeProfiles(profile);
    withCredentials({ username: 'user@x.com', password: 'secret' });
    // The sign-in step landed somewhere outside the connection (a redirect, an
    // embedded widget, or a moved session) — every later act sees that page.
    act.mockImplementation(() => {
      sessions.page.setUrl('https://app.example.com.evil.net/login');
      return Promise.resolve();
    });

    // The refusal is raised from inside the flow's timers, so the rejection is
    // claimed before the fake clock advances.
    const service = new BrowserCredentialSigninService(
      sessions as unknown as BrowserbaseSessionService,
      profiles as unknown as BrowserAuthProfileService,
    );
    const promise = service.signInWithStoredCredentials(input);
    const assertion = expect(promise).rejects.toBeInstanceOf(
      UnexpectedPageOriginError,
    );
    await jest.runAllTimersAsync().catch(() => undefined);
    await assertion;

    // Recorded for support, with the host named — and no secret was typed.
    expect(profiles.recordSignInAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'error',
        detail: expect.stringContaining('app.example.com.evil.net'),
      }),
    );
    expect(profiles.markVerified).not.toHaveBeenCalled();
    // The session stays open so a human can take over in the live view.
    expect(sessions.closeSession).not.toHaveBeenCalled();
  });

  it('throws when the profile does not exist', async () => {
    const sessions = makeSessions(jest.fn(), jest.fn());
    const profiles = makeProfiles(null);
    const service = new BrowserCredentialSigninService(
      sessions as unknown as BrowserbaseSessionService,
      profiles as unknown as BrowserAuthProfileService,
    );

    await expect(
      service.signInWithStoredCredentials(input),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(sessions.createStagehand).not.toHaveBeenCalled();
  });

  it('rejects a URL whose host does not belong to the connection (no browser opened)', async () => {
    const sessions = makeSessions(jest.fn(), jest.fn());
    const profiles = makeProfiles(profile);
    // The host guard rejects a mismatched URL before any browser work.
    profiles.assertUrlMatchesProfileHostname.mockImplementation(() => {
      throw new BadRequestException('host mismatch');
    });
    const service = new BrowserCredentialSigninService(
      sessions as unknown as BrowserbaseSessionService,
      profiles as unknown as BrowserAuthProfileService,
    );

    await expect(
      service.signInWithStoredCredentials({
        ...input,
        url: 'https://evil.example.net/login',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(sessions.createStagehand).not.toHaveBeenCalled();
  });
});
