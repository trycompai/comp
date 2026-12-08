import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoredAuth } from '../shared/types';

const state = vi.hoisted(() => ({
  file: new Map<string, unknown>(),
  storeOptions: null as Record<string, unknown> | null,
  isEncryptionAvailable: vi.fn(),
  getSelectedStorageBackend: vi.fn(),
  encryptString: vi.fn(),
  decryptString: vi.fn(),
  restrictToOwner: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => state.isEncryptionAvailable(),
    getSelectedStorageBackend: () => state.getSelectedStorageBackend(),
    encryptString: (s: string) => state.encryptString(s),
    decryptString: (b: Buffer) => state.decryptString(b),
  },
}));

vi.mock('electron-store', () => ({
  default: class FakeStore {
    path = '/home/user/.config/comp-ai-device-agent/comp-device-agent.json';
    constructor(options: { defaults: Record<string, unknown> }) {
      state.storeOptions = options;
      for (const [key, value] of Object.entries(options.defaults)) {
        if (!state.file.has(key)) state.file.set(key, value);
      }
    }
    get(key: string): unknown {
      return state.file.get(key);
    }
    set(key: string, value: unknown): void {
      state.file.set(key, value);
    }
  },
}));

vi.mock('./file-permissions', () => ({
  restrictToOwner: (p: string) => state.restrictToOwner(p),
}));
vi.mock('./logger', () => ({ log: vi.fn() }));

const originalPlatform = process.platform;
const auth: StoredAuth = {
  sessionToken: 'tok_example_session',
  cookieName: 'better-auth.session_token',
  userId: 'usr_1',
  organizations: [{ organizationId: 'org_1', organizationName: 'Example', deviceId: 'dev_1' }],
};

function useKeystore(backend: string | null): void {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  state.isEncryptionAvailable.mockReturnValue(backend !== null);
  state.getSelectedStorageBackend.mockReturnValue(backend ?? 'basic_text');
}

function fileContents(): string {
  return JSON.stringify(Object.fromEntries(state.file));
}

describe('store auth persistence', () => {
  beforeEach(() => {
    vi.resetModules();
    state.file.clear();
    state.storeOptions = null;
    state.isEncryptionAvailable.mockReset();
    state.getSelectedStorageBackend.mockReset();
    state.encryptString.mockReset();
    state.decryptString.mockReset();
    state.restrictToOwner.mockReset();
    state.encryptString.mockImplementation((s: string) => Buffer.from(`enc:${s}`));
    state.decryptString.mockImplementation((b: Buffer) => b.toString().replace(/^enc:/, ''));
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  it('creates the store file with owner-only permissions', async () => {
    useKeystore('gnome_libsecret');
    await import('./store');
    expect(state.storeOptions?.configFileMode).toBe(0o600);
    expect(state.restrictToOwner).toHaveBeenCalledWith(
      '/home/user/.config/comp-ai-device-agent/comp-device-agent.json',
    );
  });

  it('does not write the session token to disk when no OS keystore is available', async () => {
    useKeystore(null);
    const { setAuth, getAuth } = await import('./store');
    setAuth(auth);
    expect(fileContents()).not.toContain('tok_example_session');
    expect(getAuth()).toEqual(auth);
  });

  it('does not write the session token to disk with the Linux basic_text backend', async () => {
    useKeystore('basic_text');
    state.isEncryptionAvailable.mockReturnValue(true);
    const { setAuth, getAuth } = await import('./store');
    setAuth(auth);
    expect(state.encryptString).not.toHaveBeenCalled();
    expect(fileContents()).not.toContain('tok_example_session');
    expect(getAuth()).toEqual(auth);
  });

  it('writes an encrypted blob when an OS keystore is available', async () => {
    useKeystore('gnome_libsecret');
    const { setAuth, getAuth } = await import('./store');
    setAuth(auth);
    expect(fileContents()).not.toContain('tok_example_session');
    expect(state.file.get('auth')).toMatchObject({ sessionTokenBlob: { encrypted: true } });
    expect(getAuth()).toEqual(auth);
  });

  it('migrates a legacy plaintext record to an encrypted blob without sign-out', async () => {
    useKeystore('kwallet5');
    state.file.set('auth', { ...auth, sessionToken: 'tok_legacy' });
    const { getAuth } = await import('./store');
    expect(getAuth()?.sessionToken).toBe('tok_legacy');
    expect(fileContents()).not.toContain('tok_legacy');
    expect(state.file.get('auth')).toMatchObject({ sessionTokenBlob: { encrypted: true } });
  });

  it('re-protects a clear-text blob when an OS keystore is available', async () => {
    useKeystore('gnome_libsecret');
    const { sessionToken: _token, ...meta } = auth;
    state.file.set('auth', {
      ...meta,
      sessionTokenBlob: { encrypted: false, value: 'tok_legacy' },
    });
    const { getAuth } = await import('./store');
    expect(getAuth()?.sessionToken).toBe('tok_legacy');
    expect(fileContents()).not.toContain('tok_legacy');
  });

  it('removes a clear-text blob from disk and keeps the session for this run when no keystore', async () => {
    useKeystore(null);
    const { sessionToken: _token, ...meta } = auth;
    state.file.set('auth', {
      ...meta,
      sessionTokenBlob: { encrypted: false, value: 'tok_legacy' },
    });
    const { getAuth } = await import('./store');
    expect(getAuth()?.sessionToken).toBe('tok_legacy');
    expect(fileContents()).not.toContain('tok_legacy');
    expect(getAuth()?.sessionToken).toBe('tok_legacy');
  });

  it('remembers allowed organizations per user, across sign-out', async () => {
    useKeystore('gnome_libsecret');
    const { approveOrganization, getApprovedOrganizationIds, clearAuth } = await import('./store');
    expect(getApprovedOrganizationIds('usr_1')).toEqual([]);
    approveOrganization({ userId: 'usr_1', organizationId: 'org_1' });
    approveOrganization({ userId: 'usr_1', organizationId: 'org_1' });
    clearAuth();
    expect(getApprovedOrganizationIds('usr_1')).toEqual(['org_1']);
    expect(getApprovedOrganizationIds('usr_2')).toEqual([]);
  });

  it('clearAuth removes the in-memory session', async () => {
    useKeystore(null);
    const { setAuth, getAuth, clearAuth } = await import('./store');
    setAuth(auth);
    clearAuth();
    expect(getAuth()).toBeNull();
  });
});
