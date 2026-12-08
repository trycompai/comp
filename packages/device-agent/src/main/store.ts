import { app } from 'electron';
import Store from 'electron-store';
import type { CheckResult, StoredAuth } from '../shared/types';
import { restrictToOwner } from './file-permissions';
import { log } from './logger';
import type { SecureTokenBlob } from './secure-storage';
import { secureReadToken, secureStoreToken } from './secure-storage';

declare const __PORTAL_URL__: string;
declare const __API_URL__: string;

interface PersistedAuth {
  sessionTokenBlob: SecureTokenBlob;
  cookieName: string;
  userId: string;
  organizations: StoredAuth['organizations'];
}

interface LegacyPlaintextAuth {
  sessionToken: string;
  cookieName: string;
  userId: string;
  organizations: StoredAuth['organizations'];
}

interface StoreSchema {
  auth: PersistedAuth | LegacyPlaintextAuth | null;
  portalUrl: string;
  apiUrl: string;
  lastCheckResults: CheckResult[];
  checkIntervalMs: number;
  openAtLogin: boolean;
  approvedOrganizations: Record<string, string[]>;
}

const isDev = !app.isPackaged;
const defaultPortalUrl = isDev ? 'http://localhost:3002' : __PORTAL_URL__;
const defaultApiUrl = isDev ? 'http://localhost:3333' : __API_URL__;

const store = new Store<StoreSchema>({
  name: 'comp-device-agent',
  encryptionKey: 'comp-device-agent-v1',
  configFileMode: 0o600,
  defaults: {
    auth: null,
    portalUrl: defaultPortalUrl,
    apiUrl: defaultApiUrl,
    lastCheckResults: [],
    checkIntervalMs: 60 * 60 * 1000, // 1 hour
    openAtLogin: true,
    // Empty, so every install asks once at its next sign-in, including for the
    // organizations it already reported to without anyone asking.
    approvedOrganizations: {},
  },
});

restrictToOwner(store.path);

/** Holds the session when no OS keystore can protect it on disk. */
let memoryAuth: StoredAuth | null = null;

// Always sync URLs with the current environment so dev
// doesn't accidentally keep a cached production URL (or vice-versa).
if (store.get('portalUrl') !== defaultPortalUrl) {
  store.set('portalUrl', defaultPortalUrl);
  // Clear auth too since the session token is for the old portal
  store.set('auth', null);
}
if (store.get('apiUrl') !== defaultApiUrl) {
  store.set('apiUrl', defaultApiUrl);
}

function isPersistedAuth(value: unknown): value is PersistedAuth {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sessionTokenBlob' in value &&
    typeof (value as { sessionTokenBlob: unknown }).sessionTokenBlob === 'object'
  );
}

export function getAuth(): StoredAuth | null {
  if (memoryAuth) return memoryAuth;

  const raw = store.get('auth');
  if (!raw) return null;

  if (isPersistedAuth(raw) && raw.sessionTokenBlob.encrypted) {
    const token = secureReadToken(raw.sessionTokenBlob);
    if (!token) return null;
    return {
      sessionToken: token,
      cookieName: raw.cookieName,
      userId: raw.userId,
      organizations: raw.organizations,
    };
  }

  // Legacy record with a clear-text token: encrypt it, or move it to memory
  // when no OS keystore is available. The session stays valid for this run.
  const token = isPersistedAuth(raw)
    ? secureReadToken(raw.sessionTokenBlob)
    : (raw as LegacyPlaintextAuth).sessionToken;
  if (!token) {
    store.set('auth', null);
    return null;
  }
  const auth: StoredAuth = {
    sessionToken: token,
    cookieName: raw.cookieName,
    userId: raw.userId,
    organizations: raw.organizations,
  };
  setAuth(auth);
  return auth;
}

export function setAuth(auth: StoredAuth): void {
  const sessionTokenBlob = secureStoreToken(auth.sessionToken);
  if (!sessionTokenBlob) {
    log(
      'No OS keystore available: the session is kept in memory only. Sign in again after the agent restarts.',
      'WARN',
    );
    memoryAuth = auth;
    store.set('auth', null);
    return;
  }
  memoryAuth = null;
  const persisted: PersistedAuth = {
    sessionTokenBlob,
    cookieName: auth.cookieName,
    userId: auth.userId,
    organizations: auth.organizations,
  };
  store.set('auth', persisted);
}

export function clearAuth(): void {
  memoryAuth = null;
  store.set('auth', null);
  store.set('lastCheckResults', []);
}

export function getPortalUrl(): string {
  return store.get('portalUrl');
}

export function setPortalUrl(url: string): void {
  store.set('portalUrl', url);
}

export function getApiUrl(): string {
  return store.get('apiUrl');
}

export function setApiUrl(url: string): void {
  store.set('apiUrl', url);
}

export function getLastCheckResults(): CheckResult[] {
  return store.get('lastCheckResults');
}

export function setLastCheckResults(results: CheckResult[]): void {
  store.set('lastCheckResults', results);
}

/**
 * The organizations a user on this machine allowed the agent to report to, keyed
 * by user so one person's choice never stands in for another's. Outlives sign-out
 * on purpose, so a returning user is not asked again.
 */
export function getApprovedOrganizationIds(userId: string): string[] {
  return store.get('approvedOrganizations')[userId] ?? [];
}

export function approveOrganization({
  userId,
  organizationId,
}: {
  userId: string;
  organizationId: string;
}): void {
  const approved = store.get('approvedOrganizations');
  const forUser = approved[userId] ?? [];
  if (forUser.includes(organizationId)) return;
  store.set('approvedOrganizations', { ...approved, [userId]: [...forUser, organizationId] });
}

export function getCheckInterval(): number {
  return store.get('checkIntervalMs');
}

export function getOpenAtLogin(): boolean {
  return store.get('openAtLogin');
}

export function setOpenAtLogin(value: boolean): void {
  store.set('openAtLogin', value);
}

export default store;
