import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const encryptStringMock = vi.fn();
const decryptStringMock = vi.fn();
const isEncryptionAvailableMock = vi.fn();
const getSelectedStorageBackendMock = vi.fn();

vi.mock('electron', () => ({
  safeStorage: {
    encryptString: (s: string) => encryptStringMock(s),
    decryptString: (b: Buffer) => decryptStringMock(b),
    isEncryptionAvailable: () => isEncryptionAvailableMock(),
    getSelectedStorageBackend: () => getSelectedStorageBackendMock(),
  },
}));

const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform });
}

describe('secureStoreToken / secureReadToken', () => {
  beforeEach(() => {
    encryptStringMock.mockReset();
    decryptStringMock.mockReset();
    isEncryptionAvailableMock.mockReset();
    getSelectedStorageBackendMock.mockReset();
    setPlatform('darwin');
  });

  afterEach(() => {
    setPlatform(originalPlatform);
  });

  it('encrypts with safeStorage when available and marks the blob encrypted', async () => {
    isEncryptionAvailableMock.mockReturnValue(true);
    encryptStringMock.mockReturnValue(Buffer.from('enc-bytes'));
    const { secureStoreToken } = await import('./secure-storage');
    const blob = secureStoreToken('tok_abc');
    expect(blob).toEqual({ encrypted: true, value: 'ZW5jLWJ5dGVz' }); // base64 of 'enc-bytes'
    expect(encryptStringMock).toHaveBeenCalledWith('tok_abc');
  });

  it('returns null instead of a plaintext blob when safeStorage is unavailable', async () => {
    isEncryptionAvailableMock.mockReturnValue(false);
    const { secureStoreToken } = await import('./secure-storage');
    const blob = secureStoreToken('tok_abc');
    expect(blob).toBeNull();
    expect(encryptStringMock).not.toHaveBeenCalled();
  });

  it('returns null on Linux when the selected backend is basic_text', async () => {
    setPlatform('linux');
    isEncryptionAvailableMock.mockReturnValue(true);
    getSelectedStorageBackendMock.mockReturnValue('basic_text');
    const { secureStoreToken, isSecureStorageAvailable } = await import('./secure-storage');
    expect(isSecureStorageAvailable()).toBe(false);
    expect(secureStoreToken('tok_abc')).toBeNull();
    expect(encryptStringMock).not.toHaveBeenCalled();
  });

  it('encrypts on Linux when an OS keystore backend is selected', async () => {
    setPlatform('linux');
    isEncryptionAvailableMock.mockReturnValue(true);
    getSelectedStorageBackendMock.mockReturnValue('gnome_libsecret');
    encryptStringMock.mockReturnValue(Buffer.from('enc-bytes'));
    const { secureStoreToken } = await import('./secure-storage');
    expect(secureStoreToken('tok_abc')).toEqual({ encrypted: true, value: 'ZW5jLWJ5dGVz' });
  });

  it('decrypts encrypted blobs via safeStorage', async () => {
    decryptStringMock.mockReturnValue('tok_abc');
    const { secureReadToken } = await import('./secure-storage');
    const value = secureReadToken({ encrypted: true, value: 'ZW5jLWJ5dGVz' });
    expect(value).toBe('tok_abc');
    expect(decryptStringMock).toHaveBeenCalledWith(Buffer.from('enc-bytes'));
  });

  it('reads plaintext blobs when not encrypted', async () => {
    const { secureReadToken } = await import('./secure-storage');
    const value = secureReadToken({ encrypted: false, value: 'tok_abc' });
    expect(value).toBe('tok_abc');
  });

  it('returns null when blob is null/undefined', async () => {
    const { secureReadToken } = await import('./secure-storage');
    expect(secureReadToken(null)).toBeNull();
    expect(secureReadToken(undefined)).toBeNull();
  });

  it('returns null when decryption fails (corrupted blob)', async () => {
    decryptStringMock.mockImplementation(() => {
      throw new Error('decrypt failed');
    });
    const { secureReadToken } = await import('./secure-storage');
    const value = secureReadToken({ encrypted: true, value: 'YmFk' });
    expect(value).toBeNull();
  });
});
