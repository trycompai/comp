import { safeStorage } from 'electron';

export interface SecureTokenBlob {
  encrypted: boolean;
  /** base64 when encrypted, raw string when not (legacy records only). */
  value: string;
}

/**
 * True only when an OS keystore protects the encryption key. On Linux the
 * `basic_text` backend uses a fixed, public password, so it does not count.
 */
export function isSecureStorageAvailable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform !== 'linux') return true;
  const backend = safeStorage.getSelectedStorageBackend();
  return backend !== 'basic_text' && backend !== 'unknown';
}

/** Returns null when no OS keystore is available. The caller must not persist the token then. */
export function secureStoreToken(token: string): SecureTokenBlob | null {
  if (!isSecureStorageAvailable()) return null;
  const buf = safeStorage.encryptString(token);
  return { encrypted: true, value: buf.toString('base64') };
}

export function secureReadToken(blob: SecureTokenBlob | null | undefined): string | null {
  if (!blob) return null;
  if (!blob.encrypted) return blob.value;
  try {
    const buf = Buffer.from(blob.value, 'base64');
    return safeStorage.decryptString(buf);
  } catch {
    return null;
  }
}
