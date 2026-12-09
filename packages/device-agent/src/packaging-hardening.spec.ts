import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const packageRoot = join(__dirname, '..');
const require = createRequire(__filename);

interface BuilderConfig {
  asar?: boolean;
  afterPack?: string;
  mac?: { entitlements?: string; entitlementsInherit?: string };
}

const config = require(join(packageRoot, 'electron-builder.config.js')) as BuilderConfig;
const { WANTED_FUSES } = require(join(packageRoot, 'scripts', 'electron-fuses.js')) as {
  WANTED_FUSES: Record<string, boolean>;
};

const entitlementKeys = (relativePath: string): Map<string, string> => {
  const xml = readFileSync(join(packageRoot, relativePath), 'utf8');
  const entries = new Map<string, string>();
  for (const match of xml.matchAll(/<key>([^<]+)<\/key>\s*<(true|false)\s*\/>/g)) {
    entries.set(match[1], match[2]);
  }
  return entries;
};

describe('electron-builder packaging hardening', () => {
  it('packs the app as asar and flips fuses in afterPack', () => {
    expect(config.asar).toBe(true);
    expect(config.afterPack).toBe('./scripts/electron-fuses.js');
  });

  it('turns off node entry points and enables asar integrity', () => {
    expect(WANTED_FUSES).toEqual({
      RunAsNode: false,
      EnableNodeOptionsEnvironmentVariable: false,
      EnableNodeCliInspectArguments: false,
      EnableEmbeddedAsarIntegrityValidation: true,
      OnlyLoadAppFromAsar: true,
      EnableCookieEncryption: true,
      LoadBrowserProcessSpecificV8Snapshot: false,
      GrantFileProtocolExtraPrivileges: false,
    });
  });

  it('grants only the macOS entitlements the app needs', () => {
    const files = new Set([config.mac?.entitlements, config.mac?.entitlementsInherit]);
    for (const file of files) {
      expect(file).toBeDefined();
      const keys = entitlementKeys(file ?? '');
      expect(keys.get('com.apple.security.cs.allow-jit')).toBe('true');
      expect(keys.has('com.apple.security.cs.allow-unsigned-executable-memory')).toBe(false);
      expect(keys.has('com.apple.security.cs.allow-dyld-environment-variables')).toBe(false);
    }
  });
});
