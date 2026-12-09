import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceInfo } from '../shared/types';

const openExternalMock = vi.fn(async (_url: string) => undefined);
const showMessageBoxSyncMock = vi.fn();
const appFocusMock = vi.fn();

vi.mock('electron', () => ({
  app: { focus: (options: unknown) => appFocusMock(options) },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: (url: string) => openExternalMock(url) },
  dialog: { showMessageBoxSync: (options: unknown) => showMessageBoxSyncMock(options) },
}));

vi.mock('./logger', () => ({ log: vi.fn() }));

/** Organizations the user already allowed this device to report to. */
const approvedOrganizationIds = vi.fn((_userId: string): string[] => ['org_1']);
const approveOrganizationMock = vi.fn();
const setAuthMock = vi.fn();

vi.mock('./store', () => ({
  clearAuth: vi.fn(),
  getApiUrl: () => 'https://api.test',
  getPortalUrl: () => 'https://portal.test',
  setAuth: (auth: unknown) => setAuthMock(auth),
  getApprovedOrganizationIds: (userId: string) => approvedOrganizationIds(userId),
  approveOrganization: (args: unknown) => approveOrganizationMock(args),
}));

type RequestHandler = (req: { url: string }, res: FakeResponse) => void;
interface FakeResponse {
  writeHead: (status: number, headers: Record<string, string>) => void;
  end: (body: string) => void;
}

let requestHandler: RequestHandler | null = null;

vi.mock('node:http', () => ({
  createServer: (handler: RequestHandler) => {
    requestHandler = handler;
    return {
      listen: (_port: number, _host: string, onListening: () => void) => onListening(),
      address: () => ({ port: 4567 }),
      on: vi.fn(),
      close: vi.fn(),
    };
  },
}));

const deviceInfo: DeviceInfo = {
  name: 'Laptop',
  hostname: 'laptop',
  platform: 'macos',
  osVersion: '15.0',
  serialNumber: 'SN1',
  hardwareModel: 'MacBookPro',
};

const fetchMock = vi.fn();

function deliverCallback(authUrl: string): void {
  const state = new URL(authUrl).searchParams.get('state');
  requestHandler?.(
    { url: `/auth-callback?code=code_1&state=${state}` },
    { writeHead: vi.fn(), end: vi.fn() },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  approvedOrganizationIds.mockImplementation(() => ['org_1']);
  vi.resetModules();
  requestHandler = null;
  vi.stubGlobal('fetch', fetchMock);
});

/**
 * Being listed by the API only means some organization holds a membership for the user's
 * address — one the user may never have agreed to. The device's identity and check results go
 * only to organizations the user allowed, by name.
 */
describe('choosing the organizations this device reports to', () => {
  const twoOrgs = [
    { organizationId: 'org_1', organizationName: 'Employer' },
    { organizationId: 'org_2', organizationName: 'Stranger Inc' },
  ];

  async function signInListing(organizations: typeof twoOrgs) {
    fetchMock
      .mockResolvedValueOnce(Response.json({ session_token: 'tok_test', user_id: 'usr_1' }))
      .mockResolvedValueOnce(Response.json({ organizations }))
      .mockImplementation(async () => Response.json({ deviceId: 'dev_1' }));
    const { performLogin } = await import('./auth');
    const login = performLogin(deviceInfo);
    await vi.waitFor(() => expect(openExternalMock).toHaveBeenCalledTimes(1));
    deliverCallback(openExternalMock.mock.calls[0][0]);
    return login;
  }

  const registeredOrgIds = () =>
    (fetchMock.mock.calls as unknown as [string, RequestInit][])
      .filter(([url]) => url.endsWith('/v1/device-agent/register'))
      .map(([, init]) => JSON.parse(String(init.body)).organizationId);

  it('does not ask when every listed organization is already allowed', async () => {
    const auth = await signInListing([twoOrgs[0]]);

    expect(showMessageBoxSyncMock).not.toHaveBeenCalled();
    expect(appFocusMock).not.toHaveBeenCalled();
    expect(registeredOrgIds()).toEqual(['org_1']);
    expect(auth?.organizations).toHaveLength(1);
  });

  it('never registers with an organization the user declines', async () => {
    showMessageBoxSyncMock.mockReturnValue(1); // Don't Allow

    const auth = await signInListing(twoOrgs);

    expect(showMessageBoxSyncMock).toHaveBeenCalledTimes(1);
    expect(showMessageBoxSyncMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('Stranger Inc'),
        // Enter must not share anything: the default is the refusal.
        buttons: ['Allow', "Don't Allow"],
        defaultId: 1,
        cancelId: 1,
      }),
    );
    expect(appFocusMock).toHaveBeenCalledWith({ steal: true });
    expect(registeredOrgIds()).toEqual(['org_1']);
    expect(approveOrganizationMock).not.toHaveBeenCalled();
    expect(auth?.organizations.map((o) => o.organizationId)).toEqual(['org_1']);
  });

  it('registers with, and remembers, an organization the user allows', async () => {
    showMessageBoxSyncMock.mockReturnValue(0); // Allow

    await signInListing(twoOrgs);

    expect(registeredOrgIds()).toEqual(['org_1', 'org_2']);
    expect(approveOrganizationMock).toHaveBeenCalledWith({
      userId: 'usr_1',
      organizationId: 'org_2',
    });
  });

  it('asks even about a sole organization, and stops when the user declines it', async () => {
    approvedOrganizationIds.mockImplementation(() => []);
    showMessageBoxSyncMock.mockReturnValue(1);

    const auth = await signInListing([twoOrgs[1]]);

    expect(registeredOrgIds()).toEqual([]);
    // The question, then the notice that nothing is being reported.
    expect(showMessageBoxSyncMock).toHaveBeenCalledTimes(2);
    expect(auth).toBeNull();
    expect(setAuthMock).not.toHaveBeenCalled();
  });
});

/**
 * The code in the browser redirect is not enough to sign in: only this agent holds the
 * verifier whose hash went through the portal.
 */
describe('proof of possession for the sign-in code', () => {
  it('sends only the challenge to the browser and the verifier only to the exchange', async () => {
    const { createHash } = await import('node:crypto');
    fetchMock
      .mockResolvedValueOnce(Response.json({ session_token: 'tok_test', user_id: 'usr_1' }))
      .mockResolvedValueOnce(Response.json({ organizations: [{ organizationId: 'org_1', organizationName: 'Employer' }] }))
      .mockImplementation(async () => Response.json({ deviceId: 'dev_1' }));
    const { performLogin } = await import('./auth');
    const login = performLogin(deviceInfo);
    await vi.waitFor(() => expect(openExternalMock).toHaveBeenCalledTimes(1));
    const authUrl = openExternalMock.mock.calls[0][0];
    deliverCallback(authUrl);
    await login;

    const challenge = new URL(authUrl).searchParams.get('code_challenge');
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [exchangeUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(exchangeUrl).toBe('https://api.test/v1/device-agent/exchange-code');
    const body = JSON.parse(String(init.body));
    expect(body.code).toBe('code_1');
    expect(authUrl).not.toContain(body.code_verifier);
    expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(challenge);
  });
});
