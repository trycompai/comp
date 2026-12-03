import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./logger', () => ({ log: vi.fn() }));

const isWindows = process.platform === 'win32';

describe('restrictToOwner', () => {
  let dir: string | null = null;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it.skipIf(isWindows)('sets the file to 0600 and its directory to 0700', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'device-agent-perm-'));
    chmodSync(dir, 0o755);
    const file = path.join(dir, 'comp-device-agent.json');
    writeFileSync(file, '{}', { mode: 0o644 });
    chmodSync(file, 0o644);

    const { restrictToOwner } = await import('./file-permissions');
    restrictToOwner(file);

    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it.skipIf(isWindows)('does not throw when the file does not exist yet', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'device-agent-perm-'));
    chmodSync(dir, 0o755);
    const { restrictToOwner } = await import('./file-permissions');
    expect(() => restrictToOwner(path.join(dir ?? '', 'missing.json'))).not.toThrow();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});
